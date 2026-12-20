import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  PALETTE,
  Stage,
  Timeline,
  Group,
  VectorPath,
  Viewport3D,
  Camera3D,
  MATERIAL_SHADERS,
  PROCEDURAL_TEXTURES,
  Material3D,
  Mesh3D,
  extrude2D,
  revolve2D,
  morph3D,
  parseObjMesh,
  computePolyhedronTopology,
  sanitizeSvgXml,
  parseSvgTransform,
  parseSvgDocument,
  SvgMobject,
  Write,
  Create,
  FadeIn,
  LaggedStartMap,
  Scene,
  isGradientDescriptor,
  auditSceneGeometry,
  auditVisualMomentum,
} from '../src/index.js';

// ============================================================================
// 1. Material3D — 6 Shaders, 4 Procedural UV Textures, Validation & Determinism
// ============================================================================

test('W9-M4 Material3D: all 6 shaders & 4 procedural UV textures produce deterministic distinct results', () => {
  assert.deepEqual([...MATERIAL_SHADERS], ['flat', 'lambert', 'phong', 'toon', 'fresnel', 'wireframe']);
  assert.deepEqual([...PROCEDURAL_TEXTURES], ['checker', 'stripes', 'grid', 'noise']);

  const N = [0, 0, 1];
  const V = [0, -0.5, 0.8660254];
  const L = [0.3, -0.4, 0.8660254];

  const outputs = {};
  for (const shader of MATERIAL_SHADERS) {
    const mat = new Material3D({
      shader,
      color: '#60A5FA',
      secondaryColor: '#27272A',
      fresnelColor: '#EAB308',
      toonBands: 4,
      specular: 0.55,
      shininess: 24,
    });
    const col = mat.evaluateFaceColor(N, V, L, [0.25, 0.25]);
    outputs[shader] = col;
    if (shader === 'wireframe') {
      assert.equal(col, null, 'wireframe shader must return null fill');
    } else {
      assert.match(col, /^rgba?\(/, `${shader} must return valid rgb()/rgba() CSS color`);
    }
  }

  // Distinct visual responses across shaders
  assert.notEqual(outputs.flat, outputs.lambert);
  assert.notEqual(outputs.lambert, outputs.phong);
  assert.notEqual(outputs.flat, outputs.fresnel);

  // Fresnel rim boost at grazing angle vs head-on angle
  const fresnelMat = new Material3D({ shader: 'fresnel', color: '#27272A', fresnelColor: '#60A5FA', fresnelPower: 2.0 });
  const headOn = fresnelMat.evaluateFaceColor([0, 0, 1], [0, 0, 1], [0, 0, 1]);
  const grazing = fresnelMat.evaluateFaceColor([0, 0, 1], [0.98, 0, 0.199], [0, 0, 1]);
  assert.notEqual(headOn, grazing, 'fresnel shader must intensify rim color at grazing angles');

  // Toon quantization produces discrete plateaus
  const toonMat = new Material3D({ shader: 'toon', color: '#F5F5F7', toonBands: 3, specular: 0 });
  const t0 = toonMat.evaluateFaceColor([0, 0, 1], [0, 0, 1], [0.99, 0, 0.05]);
  const t1 = toonMat.evaluateFaceColor([0, 0, 1], [0, 0, 1], [0.97, 0, 0.15]);
  const t2 = toonMat.evaluateFaceColor([0, 0, 1], [0, 0, 1], [0, 0, 1]);
  assert.equal(t0, t1, 'toon shader must quantize nearby diffuse values into the same band');
  assert.notEqual(t0, t2, 'toon shader must step across distinct bands');

  // Procedural UV textures: deterministic & spatially varying
  for (const tex of PROCEDURAL_TEXTURES) {
    const mA = new Material3D({ shader: 'flat', color: '#F5F5F7', secondaryColor: '#27272A', texture: tex, textureScale: 8, textureSeed: 42 });
    const mB = new Material3D({ shader: 'flat', color: '#F5F5F7', secondaryColor: '#27272A', texture: tex, textureScale: 8, textureSeed: 42 });
    const vals = new Set();
    for (let i = 0; i < 12; i++) {
      const u = i * 0.083;
      const v = (i * 0.137) % 1;
      const sA = mA.sampleTexture(u, v);
      const sB = mB.sampleTexture(u, v);
      assert.equal(sA, sB, `texture "${tex}" must be bit-identical for identical seed & UV`);
      assert.ok(sA >= 0 && sA <= 1, `texture "${tex}" must stay within [0, 1], got ${sA}`);
      vals.add(Number(sA.toFixed(4)));
    }
    assert.ok(vals.size >= 2, `texture "${tex}" must vary spatially across UV domain`);
  }

  // Different noise seeds produce different samples
  const noise1 = new Material3D({ texture: 'noise', textureSeed: 101 });
  const noise2 = new Material3D({ texture: 'noise', textureSeed: 202 });
  assert.notEqual(noise1.sampleTexture(0.37, 0.61), noise2.sampleTexture(0.37, 0.61));

  // Material3D.opacity honored for wireframe shader (partial opacity & 0 skips emission)
  const vpWirePartial = new Viewport3D({ width: 400, height: 400 });
  vpWirePartial.add3D(Mesh3D.box({ material: new Material3D({ shader: 'wireframe', opacity: 0.25 }) }));
  const wireItems = vpWirePartial.collectSortedDrawItems(0);
  assert.equal(wireItems.length, 6);
  assert.ok(Math.abs(wireItems[0].opacity - 0.25) < 1e-9, 'wireframe draw item must honor Material3D.opacity');

  const vpWireZero = new Viewport3D({ width: 400, height: 400 });
  vpWireZero.add3D(Mesh3D.box({ material: new Material3D({ shader: 'wireframe', opacity: 0 }) }));
  assert.equal(vpWireZero.collectSortedDrawItems(0).length, 0, 'wireframe with opacity=0 must emit 0 draw items');

  // Loud validation errors
  assert.throws(() => new Material3D({ shader: 'pbr-invalid' }), RangeError);
  assert.throws(() => new Material3D({ texture: 'marble-invalid' }), RangeError);
  assert.throws(() => new Material3D({ opacity: 1.5 }), RangeError);
  assert.throws(() => new Material3D({ toonBands: 1 }), RangeError);
  assert.throws(() => new Material3D({ shininess: 0 }), RangeError);

  // Copy & snapshot isolation
  const orig = new Material3D({ shader: 'phong', color: '#EAB308', texture: 'grid' });
  const clone = orig.copy();
  clone.color = '#60A5FA';
  assert.equal(orig.color, '#EAB308');
  const snap = orig.snapshotState();
  orig.shader = 'flat';
  orig.restoreSnapshot(snap);
  assert.equal(orig.shader, 'phong');
});

// ============================================================================
// 2. Mesh3D Topology, Parametric Factories & Wavefront .obj Parser
// ============================================================================

test('W9-M4 Mesh3D: indexed topology, all 5 parametric factories & Wavefront .obj parser', () => {
  // Parametric factories + Euler characteristics
  const box = Mesh3D.box({ width: 2, height: 2, depth: 2, segments: 1 });
  assert.equal(box.getVertexCount(), 8);
  assert.equal(box.getFaceCount(), 6);
  assert.equal(computePolyhedronTopology(box.getVertices(), box.faces).eulerCharacteristic, 2);
  assert.ok(box.getUvs().length === 8);

  const sphere = Mesh3D.sphere({ radius: 1.5, widthSegments: 16, heightSegments: 10 });
  assert.equal(computePolyhedronTopology(sphere.getVertices(), sphere.faces).eulerCharacteristic, 2);
  const sphereBounds = sphere.computeBounds3D();
  assert.ok(Math.abs(sphereBounds.size[0] - 3.0) < 0.08);
  assert.ok(Math.abs(sphereBounds.size[2] - 3.0) < 1e-6);

  const cyl = Mesh3D.cylinder({ radiusTop: 0.8, radiusBottom: 1.0, height: 2.0, radialSegments: 16 });
  assert.equal(computePolyhedronTopology(cyl.getVertices(), cyl.faces).eulerCharacteristic, 2);

  const cone = Mesh3D.cone({ radius: 1.1, height: 2.2, radialSegments: 16 });
  assert.equal(computePolyhedronTopology(cone.getVertices(), cone.faces).eulerCharacteristic, 2);

  const torus = Mesh3D.torus({ radius: 1.4, tube: 0.45, radialSegments: 12, tubularSegments: 24 });
  assert.equal(computePolyhedronTopology(torus.getVertices(), torus.faces).eulerCharacteristic, 0);

  // Vertex getter/setter & bounds check
  const v0 = box.getVertex(0);
  box.setVertex(0, [v0[0] * 1.1, v0[1], v0[2]]);
  assert.ok(Math.abs(box.getVertex(0)[0] - v0[0] * 1.1) < 1e-9);
  assert.throws(() => box.getVertex(-1), RangeError);
  assert.throws(() => box.getVertex(99), RangeError);

  // Invalid mesh topology rejected loudly
  assert.throws(() => new Mesh3D({ vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 5]] }), RangeError);
  assert.throws(() => new Mesh3D({ vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 1]] }), RangeError);
  assert.throws(() => new Mesh3D({ vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1]] }), RangeError);
  assert.throws(() => new Mesh3D({ vertices: [[0, 0, NaN], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] }), RangeError);

  // Wavefront .obj parser: positive, negative relative, v/vt/vn, v//vn, comments, groups
  const objSrc = `
    # Test pyramid + quad base
    o PyramidMesh
    g body
    v -1 -1 0
    v  1 -1 0
    v  1  1 0
    v -1  1 0
    v  0  0 2
    vt 0 0
    vt 1 0
    vt 1 1
    vt 0 1
    vt 0.5 0.5
    vn 0 0 1
    f 1/1/1 4/4/1 3/3/1 2/2/1
    f -5/1 -4/2 -1/5
    f 2//1 3//1 5//1
    f 3/3/1 4/4/1 5/5/1
    f 4 1 5
  `;
  const objMesh = Mesh3D.fromOBJ(objSrc, { shader: 'lambert', color: '#EAB308' });
  assert.equal(objMesh.getVertexCount(), 5);
  assert.equal(objMesh.getFaceCount(), 5);
  assert.equal(computePolyhedronTopology(objMesh.getVertices(), objMesh.faces).eulerCharacteristic, 2);
  assert.deepEqual(objMesh.meta.objGroups, ['PyramidMesh', 'body']);
  assert.deepEqual(objMesh.getUv(4), [0.5, 0.5]);

  // Malformed / out-of-range / empty OBJ throws loudly
  assert.throws(() => parseObjMesh(''), TypeError);
  assert.throws(() => parseObjMesh('# only comments\n'), RangeError);
  assert.throws(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n'), RangeError);
  assert.throws(() => parseObjMesh('v 0 0 NaN\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), RangeError);
  assert.throws(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2\n'), SyntaxError);

  // OBJ with n-gon, negative vt indices, and faces missing UVs
  const objPartialUv = parseObjMesh(`
    v 0 0 0
    v 1 0 0
    v 1 1 0
    v 0 1 0
    v 0.5 0.5 1
    vt 0.1 0.2
    vt 0.9 0.8
    f -5/-2 -4/-1 -3/-1 -2/-2
    f 1 2 5
  `);
  assert.equal(objPartialUv.getVertexCount(), 5);
  assert.equal(objPartialUv.getFaceCount(), 2);
  assert.deepEqual(objPartialUv.getUv(0), [0.1, 0.2]);
  assert.deepEqual(objPartialUv.getUv(1), [0.9, 0.8]);
  assert.deepEqual(objPartialUv.getUv(4), [0, 0]);
});

// ============================================================================
// 3. Loop & Catmull-Clark Subdivision + Safety Caps
// ============================================================================

test('W9-M4 Mesh3D.subdivide: exact Loop & Catmull-Clark levels 1-2, Euler topology & cap guards', () => {
  const cube = Mesh3D.box({ width: 2, height: 2, depth: 2, segments: 1 });

  // Catmull-Clark level 1 & 2
  const cc1 = cube.subdivide({ scheme: 'catmull-clark', levels: 1 });
  assert.equal(cube.getFaceCount(), 6, 'subdivide must not mutate original mesh');
  assert.equal(cc1.getFaceCount(), 24);
  assert.ok(cc1.faces.every((f) => f.length === 4), 'Catmull-Clark must produce all-quad faces');
  assert.equal(computePolyhedronTopology(cc1.getVertices(), cc1.faces).eulerCharacteristic, 2);
  assert.equal(cc1.getUvs().length, cc1.getVertexCount());

  const cc2 = cube.subdivide({ scheme: 'catmull-clark', levels: 2 });
  assert.equal(cc2.getFaceCount(), 96);
  assert.equal(computePolyhedronTopology(cc2.getVertices(), cc2.faces).eulerCharacteristic, 2);
  // Catmull-Clark smooths corners inward compared to original cube bounds (size 2 -> < 2)
  assert.ok(cc2.computeBounds3D().size[0] < 1.95 && cc2.computeBounds3D().size[0] > 1.2);

  // Loop level 1 & 2 (triangulates 6 quads -> 12 tris -> 48 -> 192)
  const loop1 = cube.subdivide({ scheme: 'loop', levels: 1 });
  assert.equal(loop1.getFaceCount(), 48);
  assert.ok(loop1.faces.every((f) => f.length === 3), 'Loop must produce all-triangle faces');
  assert.equal(computePolyhedronTopology(loop1.getVertices(), loop1.faces).eulerCharacteristic, 2);

  const loop2 = cube.subdivide({ scheme: 'loop', levels: 2 });
  assert.equal(loop2.getFaceCount(), 192);
  assert.equal(computePolyhedronTopology(loop2.getVertices(), loop2.faces).eulerCharacteristic, 2);

  // Open boundary patch crease handling
  const openQuad = new Mesh3D({
    vertices: [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]],
    faces: [[0, 1, 2, 3]],
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  });
  const openCC = openQuad.subdivide({ scheme: 'catmull-clark', levels: 1 });
  assert.equal(openCC.getFaceCount(), 4);
  const openLoop = openQuad.subdivide({ scheme: 'loop', levels: 1 });
  assert.equal(openLoop.getFaceCount(), 8);

  // Non-manifold mesh (3 faces sharing one edge) stays finite without crashing
  const nonManifold = new Mesh3D({
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]],
    faces: [[0, 1, 2], [0, 1, 3], [0, 1, 4]],
  });
  const nmLoop = nonManifold.subdivide({ scheme: 'loop', levels: 1 });
  const nmCC = nonManifold.subdivide({ scheme: 'catmull-clark', levels: 1 });
  assert.equal(nmLoop.getFaceCount(), 12);
  assert.equal(nmCC.getFaceCount(), 9);
  assert.ok(Array.from(nmLoop.vertices).every(Number.isFinite));
  assert.ok(Array.from(nmCC.vertices).every(Number.isFinite));

  // Cap & validation guards
  assert.throws(() => cube.subdivide({ scheme: 'doo-sabin' }), RangeError);
  assert.throws(() => cube.subdivide({ levels: 0 }), RangeError);
  assert.throws(() => cube.subdivide({ levels: 5 }), RangeError);
  assert.throws(() => cube.subdivide({ maxFaces: 12001 }), RangeError);
  assert.throws(() => cube.subdivide({ scheme: 'catmull-clark', levels: 2, maxFaces: 50 }), RangeError);
  assert.throws(() => cube.subdivide({ scheme: 'loop', levels: 2, maxFaces: 100 }), RangeError);
});

// ============================================================================
// 4. extrude2D, revolve2D, deform, morph3D (Seek-Invariant) & < 25ms Benchmark
// ============================================================================

test('W9-M4 Mesh3D: extrude2D (concave star + bevel), revolve2D (pole weld), deform, morph3D & < 25ms/frame benchmark', () => {
  // Concave 5-point star polygon -> extrude2D with bevel
  const starPts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 140 : 58;
    const a = (i / 10) * Math.PI * 2 - Math.PI * 0.5;
    starPts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const starMesh = extrude2D(starPts, {
    depth: 0.6,
    bevel: 0.12,
    bevelSegments: 2,
    scale: 0.01,
    material: new Material3D({ shader: 'phong', color: '#EAB308' }),
  });
  assert.ok(starMesh.getFaceCount() > 30);
  const starBounds = starMesh.computeBounds3D();
  assert.ok(starBounds.size[2] > 0.7 && starBounds.size[2] < 0.95);
  assert.equal(computePolyhedronTopology(starMesh.getVertices(), starMesh.faces).eulerCharacteristic, 2);

  // Also test extrude2D accepting a VectorPath directly
  const vpRect = VectorPath.rect(-80, -50, 160, 100);
  const vpExtruded = extrude2D(vpRect, { depth: 0.8, scale: 0.01, curveSteps: 4 });
  assert.ok(vpExtruded.getFaceCount() >= 6);

  // revolve2D with pole welding (r = 0 at base & apex)
  const gobletProfile = [
    [0, -1.2],
    [0.7, -1.2],
    [0.2, -0.8],
    [0.18, -0.1],
    [0.85, 0.6],
    [0.75, 1.2],
    [0, 1.2],
  ];
  const goblet = revolve2D(gobletProfile, { segments: 24, axis: 'z', color: '#60A5FA', shader: 'fresnel' });
  assert.equal(computePolyhedronTopology(goblet.getVertices(), goblet.faces).eulerCharacteristic, 2);
  // Check poles were welded (only 2 vertices with r === 0)
  const poleVerts = goblet.getVertices().filter(([x, y]) => Math.hypot(x, y) < 1e-6);
  assert.equal(poleVerts.length, 2, 'revolve2D must weld axis-touching profile points into single poles');

  // Verify outward right-handed face normals across all 3 revolution axes ('x', 'y', 'z')
  for (const ax of ['x', 'y', 'z']) {
    const cylAxis = revolve2D([[1, -1], [1, 1]], { axis: ax, segments: 8, capEnds: true });
    const norms = cylAxis.computeFaceNormals();
    const f0 = cylAxis.faces[0];
    const v0 = cylAxis.getVertex(f0[0]);
    const n0 = norms[0];
    const radialDot = ax === 'z'
      ? (v0[0] * n0[0] + v0[1] * n0[1])
      : (ax === 'y' ? (v0[0] * n0[0] + v0[2] * n0[2]) : (v0[1] * n0[1] + v0[2] * n0[2]));
    assert.ok(radialDot > 0.5, `revolve2D axis="${ax}" side face normal must point outward, got dot=${radialDot}`);
  }

  // deform (immutable) & deformInPlace
  const baseSphere = Mesh3D.sphere({ radius: 1.0, widthSegments: 12, heightSegments: 8 });
  const origV0 = baseSphere.getVertex(0);
  const warped = baseSphere.deform((x, y, z) => [x * 1.25, y * 0.85, z + 0.15 * Math.sin(x * 3)]);
  assert.deepEqual(baseSphere.getVertex(0), origV0, 'deform() must not mutate original mesh');
  assert.notDeepEqual(warped.getVertex(1), baseSphere.getVertex(1));

  // morph3D: same-topology & different-topology (box -> sphere) with chaos-seek invariance
  const stage = new Stage();
  const tl = new Timeline({ fps: 60, duration: 2 });
  const vp = new Viewport3D({ id: 'vp_morph', width: 900, height: 600 });
  const mBox = Mesh3D.box({ id: 'morph_box', width: 1.8, height: 1.8, depth: 1.8, color: '#EAB308' });
  const mSphere = Mesh3D.sphere({ id: 'morph_target', radius: 1.4, widthSegments: 12, heightSegments: 8, color: '#60A5FA' });
  vp.add3D(mBox);
  stage.add(vp);
  tl.registerRoot(stage.root);

  morph3D(tl, mBox, mSphere, { at: 0, duration: 1.0, ease: 'linear' });
  tl.bake();

  // Seek invariance: 0 -> 60 -> 30 -> 0 -> 30 -> 60
  tl.evaluateFrame(0);
  const vAt0First = Array.from(mBox.vertices);
  const cAt0First = mBox.material.color;
  assert.equal(mBox.getVertexCount(), 8, 'frame 0 must restore exact original box vertex count');

  tl.evaluateFrame(60);
  const vAt60First = Array.from(mBox.vertices);
  const cAt60First = mBox.material.color;
  assert.equal(mBox.getVertexCount(), mSphere.getVertexCount());
  assert.equal(cAt60First, 'rgb(96, 165, 250)');

  tl.evaluateFrame(30);
  const vAt30First = Array.from(mBox.vertices);

  tl.evaluateFrame(0);
  assert.deepEqual(Array.from(mBox.vertices), vAt0First);
  assert.equal(mBox.material.color, cAt0First);

  tl.evaluateFrame(30);
  assert.deepEqual(Array.from(mBox.vertices), vAt30First);

  tl.evaluateFrame(60);
  assert.deepEqual(Array.from(mBox.vertices), vAt60First);
  assert.equal(mBox.material.color, cAt60First);

  // Viewport3D.copy() deep isolation with Mesh3D
  const vpCopy = vp.copy();
  vpCopy.objects3d[0].position[0] = 99;
  assert.equal(vp.objects3d[0].position[0], 0);

  // Performance benchmark: ~2,048-face shaded + procedural-textured Mesh3D over 60 frames < 25 ms/frame
  const benchMesh = Mesh3D.torus({
    radius: 1.6,
    tube: 0.52,
    radialSegments: 32,
    tubularSegments: 64, // 32 * 64 = 2048 quads!
    material: new Material3D({
      shader: 'phong',
      color: '#60A5FA',
      secondaryColor: '#27272A',
      texture: 'checker',
      textureScale: 10,
      showEdges: false,
    }),
  });
  assert.equal(benchMesh.getFaceCount(), 2048);

  const benchVp = new Viewport3D({
    width: 1200,
    height: 760,
    camera3d: new Camera3D({ phi: 1.1, theta: -0.7, distance: 7.5, ambientRotationRate: 0.8 }),
  });
  benchVp.add3D(benchMesh);

  // Warmup 5 frames
  for (let f = 0; f < 5; f++) {
    benchVp.collectSortedDrawItems(f / 60);
  }
  const t0 = performance.now();
  let lastItems = 0;
  for (let f = 0; f < 60; f++) {
    const items = benchVp.collectSortedDrawItems(f / 60);
    lastItems = items.length;
  }
  const elapsedMs = performance.now() - t0;
  const avgMsPerFrame = elapsedMs / 60;
  assert.equal(lastItems, 2048);
  assert.ok(
    avgMsPerFrame < 25,
    `Mesh3D 2048-face benchmark exceeded 25 ms/frame budget: ${avgMsPerFrame.toFixed(2)} ms/frame`,
  );
  // Print benchmark metric cleanly for verification log
  console.log(`[W9-M4 Benchmark] 2048-face shaded+textured Mesh3D: ${avgMsPerFrame.toFixed(2)} ms/frame avg over 60 frames (< 25 ms/frame)`);
});

// ============================================================================
// 5. SvgMobject Security Sanitizer — Exhaustive Attack Vector Rejection
// ============================================================================

test('W9-M4 SvgMobject Security: rejects XXE, script/foreignObject, on*, javascript:, remote URLs, <use> cycles & DoS bombs', () => {
  const attacks = [
    ['XXE DOCTYPE', '<!DOCTYPE svg [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]><svg><text>&xxe;</text></svg>'],
    ['XXE ENTITY', '<!ENTITY lol "lol"><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['<script> tag', '<svg viewBox="0 0 10 10"><script>alert(1)</script><rect width="5" height="5"/></svg>'],
    ['<iframe> tag', '<svg viewBox="0 0 10 10"><iframe src="x"/></svg>'],
    ['<foreignObject> tag', '<svg viewBox="0 0 10 10"><foreignObject><div/></foreignObject></svg>'],
    ['<object> tag', '<svg viewBox="0 0 10 10"><object data="x"/></svg>'],
    ['<embed> tag', '<svg viewBox="0 0 10 10"><embed src="x"/></svg>'],
    ['<audio> tag', '<svg viewBox="0 0 10 10"><audio/></svg>'],
    ['<video> tag', '<svg viewBox="0 0 10 10"><video/></svg>'],
    ['quoted onload XSS', '<svg viewBox="0 0 10 10" onload="alert(1)"><rect width="5" height="5"/></svg>'],
    ['quoted onclick XSS', '<svg viewBox="0 0 10 10"><rect onclick="evil()" width="5" height="5"/></svg>'],
    ['unquoted onclick XSS', '<svg viewBox="0 0 10 10"><rect onclick=evil() width="5" height="5"/></svg>'],
    ['javascript: href', '<svg viewBox="0 0 10 10"><a href="javascript:alert(1)"><rect width="5" height="5"/></a></svg>'],
    ['entity-obfuscated javascript:', '<svg viewBox="0 0 10 10"><a href="java&#x09;script:alert(1)"><rect width="5" height="5"/></a></svg>'],
    ['vbscript: href', '<svg viewBox="0 0 10 10"><use href="vbscript:msgbox(1)"/></svg>'],
    ['data:text/html href', '<svg viewBox="0 0 10 10"><a href="data:text/html,<script>1</script>"><rect width="5" height="5"/></a></svg>'],
    ['remote https:// in <use>', '<svg viewBox="0 0 10 10"><use href="https://example.com/icon.svg#a"/></svg>'],
    ['remote http:// in xlink:href', '<svg viewBox="0 0 10 10"><use xlink:href="http://example.com/icon.svg#a"/></svg>'],
    ['protocol-relative // remote', '<svg viewBox="0 0 10 10"><use href="//example.com/icon.svg#a"/></svg>'],
    ['remote url() in fill', '<svg viewBox="0 0 10 10"><rect fill="url(https://example.com/g.svg#g1)" width="5" height="5"/></svg>'],
    ['remote url() in style', '<svg viewBox="0 0 10 10"><rect style="fill: url(http://example.com/g#a)" width="5" height="5"/></svg>'],
    ['entity-encoded url() in fill', '<svg viewBox="0 0 10 10"><rect fill="&#117;rl(https://example.com/g.svg#g1)" width="5" height="5"/></svg>'],
    ['entity-encoded url() in style', '<svg viewBox="0 0 10 10"><rect style="background-image: &#x75;rl(http://example.com/a)" width="5" height="5"/></svg>'],
    ['namespaced <svg:script>', '<svg xmlns:svg="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><svg:script>alert(1)</svg:script></svg>'],
    ['namespaced <xhtml:foreignObject>', '<svg viewBox="0 0 10 10"><xhtml:foreignObject><div/></xhtml:foreignObject></svg>'],
    ['custom prefix x:href remote', '<svg xmlns:x="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><use x:href="https://example.com/a.svg#b"/></svg>'],
    ['data:image/svg+xml XSS', '<svg viewBox="0 0 10 10"><a href="data:image/svg+xml,<svg onload=alert(1)>"><rect width="5" height="5"/></a></svg>'],
    ['<?xml-stylesheet?> XSLT/SSRF', '<?xml-stylesheet type="text/xsl" href="https://example.com/evil.xsl"?><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
  ];

  for (const [label, payload] of attacks) {
    assert.throws(
      () => sanitizeSvgXml(payload),
      /security violation/i,
      `sanitizeSvgXml MUST reject attack "${label}"`,
    );
    assert.throws(
      () => new SvgMobject(payload),
      /security violation/i,
      `new SvgMobject MUST reject attack "${label}"`,
    );
  }

  // Cyclic <use> A -> B -> A must throw loudly
  const cyclicUseSvg = `
    <svg viewBox="0 0 100 100">
      <defs>
        <g id="nodeA"><use href="#nodeB"/></g>
        <g id="nodeB"><use href="#nodeA"/></g>
      </defs>
      <use href="#nodeA"/>
    </svg>
  `;
  assert.throws(() => parseSvgDocument(cyclicUseSvg), /cyclic <use>/i);

  // Cyclic gradient href must throw loudly
  const cyclicGradSvg = `
    <svg viewBox="0 0 100 100">
      <defs>
        <linearGradient id="gA" href="#gB"/>
        <linearGradient id="gB" href="#gA"/>
      </defs>
      <rect width="50" height="50" fill="url(#gA)"/>
    </svg>
  `;
  assert.throws(() => parseSvgDocument(cyclicGradSvg), /cyclic gradient/i);

  // Billion-use exponential expansion DoS bomb must hit maxUseExpansions cap
  const bombSvg = `
    <svg viewBox="0 0 100 100">
      <defs>
        <circle id="u0" cx="10" cy="10" r="2"/>
        <g id="u1"><use href="#u0"/><use href="#u0"/><use href="#u0"/><use href="#u0"/></g>
        <g id="u2"><use href="#u1"/><use href="#u1"/><use href="#u1"/><use href="#u1"/></g>
        <g id="u3"><use href="#u2"/><use href="#u2"/><use href="#u2"/><use href="#u2"/></g>
        <g id="u4"><use href="#u3"/><use href="#u3"/><use href="#u3"/><use href="#u3"/></g>
        <g id="u5"><use href="#u4"/><use href="#u4"/><use href="#u4"/><use href="#u4"/></g>
      </defs>
      <use href="#u5"/>
    </svg>
  `;
  assert.throws(() => parseSvgDocument(bombSvg, { maxUseExpansions: 50 }), RangeError);

  // maxNodes cap enforcement
  assert.throws(
    () => parseSvgDocument('<svg viewBox="0 0 10 10"><g><rect width="1" height="1"/><rect width="1" height="1"/></g></svg>', { maxNodes: 2 }),
    RangeError,
  );

  // Harmless XML comments, <?xml?>, <metadata>, <title>, <desc> stripped/ignored cleanly
  const benignSvg = `<?xml version="1.0" encoding="UTF-8"?>
    <!-- Harmless comment -->
    <svg viewBox="0 0 100 100">
      <title>Test Title</title>
      <desc>Test Desc</desc>
      <metadata><info>x</info></metadata>
      <circle id="c1" cx="50" cy="50" r="30" fill="#F5F5F7"/>
    </svg>`;
  const mob = new SvgMobject(benignSvg);
  assert.equal(mob.getPaths().length, 1);
  assert.ok(mob.getPath('c1') instanceof VectorPath);
});

// ============================================================================
// 6. SvgMobject Full Feature Coverage, Transforms, Gradients, Animation & QA
// ============================================================================

test('W9-M4 SvgMobject: all 7 shapes, transforms, <defs>/<use>, gradients, cascade, animations & VisualAuditor', () => {
  // parseSvgTransform: all 6 transform primitives + compact SVG number lists
  assert.deepEqual(parseSvgTransform('translate(10, 20)'), [1, 0, 0, 1, 10, 20]);
  assert.deepEqual(parseSvgTransform('translate(10-20)'), [1, 0, 0, 1, 10, -20]);
  assert.deepEqual(parseSvgTransform('scale(.5.5)'), [0.5, 0, 0, 0.5, 0, 0]);
  assert.deepEqual(parseSvgTransform('scale(2, 3)'), [2, 0, 0, 3, 0, 0]);
  assert.deepEqual(parseSvgTransform('matrix(1, 0, 0, 1, 5, -7)'), [1, 0, 0, 1, 5, -7]);
  const rot90 = parseSvgTransform('rotate(90)');
  assert.ok(Math.abs(rot90[0]) < 1e-9 && Math.abs(rot90[1] - 1) < 1e-9 && Math.abs(rot90[2] + 1) < 1e-9);
  const rotPivot = parseSvgTransform('rotate(180, 10, 20)');
  // Transforming (10, 20) around (10, 20) stays at (10, 20)
  assert.ok(Math.abs(rotPivot[0] * 10 + rotPivot[2] * 20 + rotPivot[4] - 10) < 1e-9);
  assert.ok(Math.abs(rotPivot[1] * 10 + rotPivot[3] * 20 + rotPivot[5] - 20) < 1e-9);
  const skX = parseSvgTransform('skewX(45)');
  assert.ok(Math.abs(skX[2] - 1) < 1e-9);
  const skY = parseSvgTransform('skewY(45)');
  assert.ok(Math.abs(skY[1] - 1) < 1e-9);
  assert.throws(() => parseSvgTransform('perspective(10)'), SyntaxError);

  // Full multi-element SVG document with all 7 primitives, nested <g transform>, <defs>/<use>, gradients & style cascade
  const fullSvg = `
    <svg viewBox="0 0 200 200" width="200" height="200">
      <defs>
        <linearGradient id="baseGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#EAB308" stop-opacity="1"/>
          <stop offset="100%" stop-color="#F5F5F7" stop-opacity="0.9"/>
        </linearGradient>
        <linearGradient id="inheritedGrad" href="#baseGrad" x1="0%" y1="0%" x2="100%" y2="0%"/>
        <radialGradient id="radGrad" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#60A5FA"/>
          <stop offset="100%" stop-color="#27272A"/>
        </radialGradient>
        <circle id="def_dot" cx="0" cy="0" r="8"/>
      </defs>
      <g id="outer_grp" stroke="#F5F5F7" stroke-width="2" transform="translate(100, 100)">
        <rect id="rounded_box" x="-70" y="-70" width="140" height="140" rx="18" fill="url(#radGrad)"/>
        <circle id="logo_ring" cx="0" cy="0" r="46" fill="none" stroke="url(#inheritedGrad)" stroke-width="4" stroke-dasharray="6 3"/>
        <ellipse id="orbit_ell" cx="0" cy="0" rx="60" ry="22" fill="none" stroke="#60A5FA" transform="rotate(30)"/>
        <path id="center_path" d="M -20 0 L 0 -24 L 20 0 L 0 24 Z" fill="#EAB308" stroke="none"/>
        <line id="axis_line" x1="-65" y1="0" x2="65" y2="0" style="stroke: #A1A1AA; stroke-width: 1.5; stroke-linecap: round"/>
        <polyline id="wave_poly" points="-50,45 -25,35 0,45 25,35 50,45" fill="none" stroke="#F5F5F7"/>
        <polygon id="top_tri" points="0,-62 -10,-48 10,-48" fill="#F5F5F7" stroke="none"/>
        <use id="dot_left" href="#def_dot" x="-52" y="0" fill="#EAB308" stroke="none"/>
        <use id="dot_right" xlink:href="#def_dot" x="52" y="0" fill="#60A5FA" stroke="none"/>
        <rect id="hidden_rect" x="0" y="0" width="10" height="10" display="none"/>
        <circle id="invis_circ" cx="0" cy="0" r="5" visibility="hidden"/>
      </g>
    </svg>
  `;

  const svgMob = new SvgMobject(fullSvg, { fitWidth: 360, fitHeight: 360, center: true });
  assert.ok(svgMob instanceof Group);
  assert.ok(svgMob instanceof SvgMobject);
  assert.deepEqual(svgMob.getViewBox(), { minX: 0, minY: 0, width: 200, height: 200 });

  const paths = svgMob.getPaths();
  // 9 visible shapes (7 primitives + 2 <use> instances; display:none & visibility:hidden excluded)
  assert.equal(paths.length, 9);
  assert.equal(svgMob.getPath('hidden_rect'), null);
  assert.equal(svgMob.getPath('invis_circ'), null);
  assert.ok(svgMob.getPath('dot_left') instanceof VectorPath, '<use id="dot_left"> must preserve its own id');
  assert.ok(svgMob.getPath('dot_right') instanceof VectorPath, '<use id="dot_right"> must preserve its own id');
  assert.notStrictEqual(svgMob.getPath('dot_left'), svgMob.getPath('dot_right'));
  assert.equal(svgMob.getPath('axis_line').fill, null, '<line> must not inherit non-null fill');

  // userSpaceOnUse gradient href inheritance must NOT double-apply viewBox/world transform
  const userSpaceGradSvg = `
    <svg viewBox="0 0 100 100">
      <defs>
        <linearGradient id="uBase" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="0">
          <stop offset="0%" stop-color="#EAB308"/>
          <stop offset="100%" stop-color="#60A5FA"/>
        </linearGradient>
        <linearGradient id="uDerived" href="#uBase"/>
        <linearGradient id="obbRot" x1="0" y1="0" x2="1" y2="0" gradientTransform="rotate(90, 0.5, 0.5)">
          <stop offset="0%" stop-color="#EAB308"/>
          <stop offset="100%" stop-color="#60A5FA"/>
        </linearGradient>
      </defs>
      <rect id="g1" width="100" height="100" fill="url(#uBase)"/>
      <rect id="g2" width="100" height="100" fill="url(#uDerived)"/>
      <rect id="g3" width="100" height="100" fill="url(#obbRot)"/>
    </svg>
  `;
  const gradMob = new SvgMobject(userSpaceGradSvg, { fitWidth: 200, center: true });
  assert.deepEqual(gradMob.getPath('g2').fill, gradMob.getPath('g1').fill, 'userSpaceOnUse href gradient must match parent coordinates without double-transform');
  const obbRotFill = gradMob.getPath('g3').fill;
  assert.ok(
    Math.abs(obbRotFill.x0 - 1) < 1e-6
    && Math.abs(obbRotFill.y0 - 0) < 1e-6
    && Math.abs(obbRotFill.x1 - 1) < 1e-6
    && Math.abs(obbRotFill.y1 - 1) < 1e-6,
    `objectBoundingBox gradientTransform rotate(90, 0.5, 0.5) must rotate (0,0)->(1,0) to (1,0)->(1,1), got ${JSON.stringify(obbRotFill)}`,
  );

  // <use> referencing <symbol viewBox="..."> scales into <use width/height>
  const symDoc = parseSvgDocument(`
    <svg viewBox="0 0 100 100">
      <defs><symbol id="symIcon" viewBox="0 0 10 10"><rect x="0" y="0" width="10" height="10" fill="#fff"/></symbol></defs>
      <use href="#symIcon" x="10" y="20" width="40" height="40"/>
    </svg>
  `, { center: false });
  const symXs = symDoc.paths[0].segments.flat().map((p) => p.x);
  const symYs = symDoc.paths[0].segments.flat().map((p) => p.y);
  assert.ok(Math.abs(Math.min(...symXs) - 10) < 1e-6 && Math.abs(Math.max(...symXs) - 50) < 1e-6);
  assert.ok(Math.abs(Math.min(...symYs) - 20) < 1e-6 && Math.abs(Math.max(...symYs) - 60) < 1e-6);

  // Degenerate 1D <svg> without viewBox (single horizontal line) centers around line bounds
  const hLineDoc = parseSvgDocument('<svg><line x1="10" y1="50" x2="110" y2="50" stroke="#fff"/></svg>');
  assert.equal(hLineDoc.viewBox.width, 100);
  assert.equal(hLineDoc.paths[0].segments[0][0].x, -50);
  assert.equal(hLineDoc.paths[0].segments[0][3].x, 50);

  // Gradients resolved into Fremion gradient descriptors
  const boxPath = svgMob.getPath('rounded_box');
  const ringPath = svgMob.getPath('logo_ring');
  assert.ok(boxPath instanceof VectorPath);
  assert.ok(ringPath instanceof VectorPath);
  assert.equal(isGradientDescriptor(boxPath.fill), true);
  assert.equal(boxPath.fill.__fmGradient, 'radial');
  assert.equal(isGradientDescriptor(ringPath.stroke), true);
  assert.equal(ringPath.stroke.__fmGradient, 'linear');
  assert.ok(ringPath.lineDash.length === 2 && ringPath.lineDash[0] > 0);

  // Centering around (0, 0) & fitWidth scaling
  const lb = svgMob.getLocalBounds();
  assert.ok(Math.abs((lb.x + lb.width * 0.5)) < 2, `Expected centered X near 0, got ${lb.x + lb.width * 0.5}`);
  assert.ok(Math.abs((lb.y + lb.height * 0.5)) < 2, `Expected centered Y near 0, got ${lb.y + lb.height * 0.5}`);
  assert.ok(lb.width <= 365 && lb.width >= 200, `Expected fitted width <= 360, got ${lb.width}`);

  // Deep copy isolation
  const copyMob = svgMob.copy();
  assert.ok(copyMob instanceof SvgMobject);
  assert.equal(copyMob.getPaths().length, 9);
  assert.notStrictEqual(copyMob.getPath('logo_ring'), svgMob.getPath('logo_ring'));
  copyMob.getPath('logo_ring').strokeWidth = 99;
  assert.notEqual(svgMob.getPath('logo_ring').strokeWidth, 99);

  // Object-options constructor form works identically
  const svgMobObj = new SvgMobject({ svg: fullSvg, fitWidth: 360 });
  assert.equal(svgMobObj.getPaths().length, 9);

  // Compatible with W9-M2 Scene + Write, LaggedStartMap(Create), FadeIn, and node.animate
  const scene = new Scene({ width: 1920, height: 1080, fps: 60 });
  const stage = scene.stage;
  const tl = scene.timeline;
  scene.add(svgMob);
  scene.play(new Write(svgMob, { runTime: 1.0, lagRatio: 0.1 }));
  scene.play(svgMob.getPath('logo_ring').animate.scale(1.15).setColor('#EAB308'), { runTime: 0.5 });
  scene.play(new LaggedStartMap(Create, copyMob, { lagRatio: 0.08, runTime: 0.8 }));
  copyMob.x = 460;
  svgMob.x = -340;
  scene.add(copyMob);
  scene.play(new FadeIn(svgMob, { runTime: 0.3 }));
  tl.bake();

  tl.evaluateFrame(30);
  assert.ok(svgMob.getPath(0).drawProgress > 0 && svgMob.getPath(8).drawProgress < svgMob.getPath(0).drawProgress);
  tl.evaluateFrame(90);
  assert.ok(Math.abs(svgMob.getPath('logo_ring').scaleX - 1.15) < 1e-4);

  // VisualAuditor integration: SvgMobject sibling paths do NOT trigger intra-SVG overlap errors
  const qaStage = new Stage();
  const qaTl = new Timeline({ fps: 60, duration: 2 });
  const qaMob = new SvgMobject(fullSvg, { fitWidth: 340, x: -320, y: 0 });
  const qaVp = new Viewport3D({ width: 520, height: 420, x: 340, y: 0 });
  qaVp.add3D(Mesh3D.box({
    width: 1.6,
    height: 1.6,
    depth: 1.6,
    material: new Material3D({ shader: 'phong', color: '#EAB308' }),
  }));
  qaStage.add(qaMob, qaVp);
  qaTl.registerRoot(qaStage.root);
  qaTl.to(qaMob, { rotation: 0.4 }, { at: 0, duration: 1.5 });
  qaTl.bake();

  const geoAudit = auditSceneGeometry(qaStage, qaTl, [0, 30, 60]);
  const geoErrors = geoAudit.violations.filter((v) => v.severity === 'error');
  assert.deepEqual(geoErrors, [], `Expected 0 VisualAuditor geometry errors for SvgMobject + Mesh3D, got ${JSON.stringify(geoErrors)}`);

  // VisualAuditor chromatic budget catches > 2 accents inside Mesh3D materials inside Viewport3D
  const accentStage = new Stage();
  const accentVp = new Viewport3D({ width: 520, height: 420, x: 0, y: 0 });
  accentVp.add3D(
    Mesh3D.box({ material: new Material3D({ shader: 'phong', color: '#EAB308' }) }),
    Mesh3D.sphere({ material: new Material3D({ shader: 'fresnel', color: '#60A5FA', fresnelColor: '#F87171' }) }),
  );
  accentStage.add(accentVp);
  const accentAudit = auditSceneGeometry(accentStage, { frames: [0] });
  assert.ok(
    accentAudit.violations.some((v) => v.rule === 'accent-budget'),
    'VisualAuditor must account for Mesh3D material chromatic colors inside Viewport3D',
  );

  // auditVisualMomentum detects Mesh3D position/scale animation inside Viewport3D
  const momStage = new Stage();
  const momTl = new Timeline({ fps: 30, duration: 9 });
  const momVp = new Viewport3D({ width: 520, height: 420 });
  const movingMesh = Mesh3D.box({ material: new Material3D({ shader: 'lambert', color: '#60A5FA' }) });
  momVp.add3D(movingMesh);
  momStage.add(momVp);
  momTl.registerRoot(momStage.root);
  momTl.action((eased) => {
    movingMesh.position = [eased * 2.0, 0, 0];
  }, { target: momVp, at: 0, duration: 9, ease: 'linear', persist: true });
  momTl.bake();
  const momAudit = auditVisualMomentum(momStage, momTl);
  assert.equal(momAudit.passed, true, 'auditVisualMomentum must detect Mesh3D position motion');

  // auditVisualMomentum also detects Mesh3D vertex deformation driven via Viewport3D updater
  const defStage = new Stage();
  const defTl = new Timeline({ fps: 30, duration: 10 });
  const defVp = new Viewport3D({ width: 520, height: 420 });
  const defMesh = Mesh3D.sphere({ radius: 1.1, widthSegments: 8, heightSegments: 6, color: '#EAB308' });
  const baseVerts = new Float64Array(defMesh.vertices);
  defVp.add3D(defMesh);
  defVp.addUpdater((_node, t) => {
    for (let i = 0; i < baseVerts.length; i += 3) {
      defMesh.vertices[i + 2] = baseVerts[i + 2] + 0.25 * Math.sin(t + baseVerts[i]);
    }
  });
  defStage.add(defVp);
  defTl.registerRoot(defStage.root);
  defTl.bake();
  const defAudit = auditVisualMomentum(defStage, defTl);
  assert.equal(defAudit.passed, true, 'auditVisualMomentum must detect Mesh3D vertex deformation via updater');
});

// ============================================================================
// 7. Regression Suite — ALL 6 CRITICAL Security Fixes (svg-mobject.js)
// ============================================================================

test('W9-M4 Regression [CRITICAL-1..6]: SVG security hardening against all bypass payloads & depth DoS', () => {
  const criticalAttacks = [
    // [CRITICAL-1] Uppercase hex entities, &colon;, semicolon-less numeric entities
    ['CRITICAL-1 uppercase hex &#X73;', '<svg viewBox="0 0 10 10"><a href="java&#X73;cript:alert(1)"><rect width="5" height="5"/></a></svg>'],
    ['CRITICAL-1 uppercase hex url &#X75;', '<svg viewBox="0 0 10 10"><rect fill="&#X75;rl(https://evil.com/g#a)" width="5" height="5"/></svg>'],
    ['CRITICAL-1 HTML5 &colon;', '<svg viewBox="0 0 10 10"><a href="javascript&colon;alert(1)"><rect width="5" height="5"/></a></svg>'],
    ['CRITICAL-1 semicolon-less &#106avascript:', '<svg viewBox="0 0 10 10"><a href="&#106avascript:alert(1)"><rect width="5" height="5"/></a></svg>'],

    // [CRITICAL-2] CSS escapes, CSS comments, @import, image-set(), expression(), <style> bodies
    ['CRITICAL-2 CSS hex escape url', '<svg viewBox="0 0 10 10"><rect style="fill: \\75 rl(https://evil.com/x)" width="5" height="5"/></svg>'],
    ['CRITICAL-2 CSS 6-digit hex escape', '<svg viewBox="0 0 10 10"><rect style="fill: \\000075rl(https://evil.com/x)" width="5" height="5"/></svg>'],
    ['CRITICAL-2 CSS backslash escape', '<svg viewBox="0 0 10 10"><rect style="fill: \\u\\r\\l(https://evil.com/x)" width="5" height="5"/></svg>'],
    ['CRITICAL-2 CSS comment split url', '<svg viewBox="0 0 10 10"><rect style="fill: u/**/rl(https://evil.com/x)" width="5" height="5"/></svg>'],
    ['CRITICAL-2 CSS @import in style attr', '<svg viewBox="0 0 10 10"><rect style="@import url(https://evil.com/a.css)" width="5" height="5"/></svg>'],
    ['CRITICAL-2 CSS image-set()', '<svg viewBox="0 0 10 10"><rect style="background: image-set(\'https://evil.com/a.png\' 1x)" width="5" height="5"/></svg>'],
    ['CRITICAL-2 CSS expression()', '<svg viewBox="0 0 10 10"><rect style="width: expression(alert(1))" width="5" height="5"/></svg>'],
    ['CRITICAL-2 <style> @import', '<svg viewBox="0 0 10 10"><style>@import "https://evil.com/a.css";</style><rect width="5" height="5"/></svg>'],
    ['CRITICAL-2 <style> escaped @import', '<svg viewBox="0 0 10 10"><style>@\\69 mport "https://evil.com/a.css";</style><rect width="5" height="5"/></svg>'],
    ['CRITICAL-2 <style> remote url()', '<svg viewBox="0 0 10 10"><style>.x { fill: url(https://evil.com/leak); }</style><rect width="5" height="5"/></svg>'],
    ['CRITICAL-2 <style> CDATA </style> smuggling', '<svg viewBox="0 0 10 10"><style><![CDATA[ </style> @import "https://evil.com/a.css"; ]]></style><rect width="5" height="5"/></svg>'],
    ['CRITICAL-2 presentation attr CSS escape', '<svg viewBox="0 0 10 10"><rect fill="\\75 rl(https://evil.com/x)" width="5" height="5"/></svg>'],

    // [CRITICAL-3] SMIL remote URIs, <handler>, arbitrary PIs, quote-smuggling on*, unsafe data:, backslash \\evil.com
    ['CRITICAL-3 <?xml-model?> PI', '<?xml-model href="https://evil.com/a.rng"?><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-3 arbitrary <?pi?>', '<?custom-pi data="x"?><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-3 <?xml?> with href', '<?xml href="https://evil.com/x"?><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-3 <handler> tag', '<svg viewBox="0 0 10 10"><handler type="application/ecmascript">alert(1)</handler></svg>'],
    ['CRITICAL-3 SMIL to remote', '<svg viewBox="0 0 10 10"><set attributeName="fill" to="https://evil.com/x"/></svg>'],
    ['CRITICAL-3 SMIL from javascript:', '<svg viewBox="0 0 10 10"><animate attributeName="fill" from="javascript:alert(1)" to="#fff"/></svg>'],
    ['CRITICAL-3 SMIL values semicolon remote', '<svg viewBox="0 0 10 10"><animate attributeName="fill" values="#fff;https://evil.com/x"/></svg>'],
    ['CRITICAL-3 SMIL attributeName=href', '<svg viewBox="0 0 10 10"><set attributeName="href" to="#ok"/></svg>'],
    ['CRITICAL-3 SMIL attributeName=xlink:href', '<svg viewBox="0 0 10 10"><set attributeName="xlink:href" to="#ok"/></svg>'],
    ['CRITICAL-3 SMIL attributeName=onclick', '<svg viewBox="0 0 10 10"><set attributeName="onclick" to="1"/></svg>'],
    ['CRITICAL-3 SMIL attributeName=src', '<svg viewBox="0 0 10 10"><set attributeName="src" to="#ok"/></svg>'],
    ['CRITICAL-3 data attr remote', '<svg viewBox="0 0 10 10"><rect data="https://evil.com/x" width="5" height="5"/></svg>'],
    ['CRITICAL-3 poster attr remote', '<svg viewBox="0 0 10 10"><rect poster="https://evil.com/p.png" width="5" height="5"/></svg>'],
    ['CRITICAL-3 formaction attr remote', '<svg viewBox="0 0 10 10"><rect formaction="https://evil.com/submit" width="5" height="5"/></svg>'],
    ['CRITICAL-3 ping attr remote', '<svg viewBox="0 0 10 10"><a ping="#ok https://evil.com/track"><rect width="5" height="5"/></a></svg>'],
    ['CRITICAL-3 backslash \\\\evil.com', '<svg viewBox="0 0 10 10"><a href="\\\\evil.com/x.svg"><rect width="5" height="5"/></a></svg>'],
    ['CRITICAL-3 data:text/plain', '<svg viewBox="0 0 10 10"><a href="data:text/plain,hello"><rect width="5" height="5"/></a></svg>'],
    ['CRITICAL-3 data:;base64 untyped', '<svg viewBox="0 0 10 10"><a href="data:;base64,PHNjcmlwdD4="><rect width="5" height="5"/></a></svg>'],
    ['CRITICAL-3 data:, untyped', '<svg viewBox="0 0 10 10"><a href="data:,alert(1)"><rect width="5" height="5"/></a></svg>'],
    ['CRITICAL-3 quote-smuggling on*', '<svg viewBox="0 0 10 10"><rect a=1" b=" onclick="alert(1)" width="5" height="5"/></svg>'],

    // [CRITICAL-5] Quoted url() with embedded ')' and malformed/unclosed url(
    ['CRITICAL-5 quoted url with )', '<svg viewBox="0 0 10 10"><rect fill="url(\'https://evil.com/a)b\')" width="5" height="5"/></svg>'],
    ['CRITICAL-5 double-quoted url with )', '<svg viewBox="0 0 10 10"><rect fill=\'url("https://evil.com/a)b")\' width="5" height="5"/></svg>'],
    ['CRITICAL-5 unclosed url(', '<svg viewBox="0 0 10 10"><rect fill="url(https://evil.com/a" width="5" height="5"/></svg>'],
    ['CRITICAL-5 unclosed quoted url(', '<svg viewBox="0 0 10 10"><rect fill="url(\'#g1" width="5" height="5"/></svg>'],

    // [CRITICAL-6] Broad xmlns* prefix bypasses
    ['CRITICAL-6 xmlns1:href remote', '<svg viewBox="0 0 10 10"><use xmlns1:href="https://evil.com/x"/></svg>'],
    ['CRITICAL-6 xmlnsfoo:src javascript:', '<svg viewBox="0 0 10 10"><rect xmlnsfoo:src="javascript:alert(1)" width="5" height="5"/></svg>'],
    ['CRITICAL-6 xmlnsbar url()', '<svg viewBox="0 0 10 10"><rect xmlnsbar="url(https://evil.com)" width="5" height="5"/></svg>'],
    ['CRITICAL-6 xmlns1 bare remote', '<svg xmlns1="https://evil.com" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-6 xmlns1:bar bare remote', '<svg xmlns1:bar="https://evil.com" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-6 xmlns1 protocol-relative //', '<svg xmlns1="//evil.com/x" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-6 xmlns1 backslash \\\\', '<svg xmlns1="\\\\evil.com\\x" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-6 xmlns:x javascript:', '<svg xmlns:x="javascript:alert(1)" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],
    ['CRITICAL-6 xmlns data:text/html', '<svg xmlns="data:text/html,<script>1</script>" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'],

    // Additional adversarial bypasses (CRLF CSS hex escapes, closing-tag smuggling, data: whitespace, CSS src(), non-alpha on*)
    ['ADVERSARIAL CRLF CSS hex @import //', '<svg viewBox="0 0 10 10"><style>@\\69\r\nmport "//evil.com/a.css";</style><rect width="5" height="5"/></svg>'],
    ['ADVERSARIAL CRLF CSS hex url(//)', '<svg viewBox="0 0 10 10"><rect style="fill: u\\72\r\nl(//evil.com/x)" width="5" height="5"/></svg>'],
    ['ADVERSARIAL CRLF CSS hex expression()', '<svg viewBox="0 0 10 10"><rect style="width: e\\78\r\npression(alert(1))" width="5" height="5"/></svg>'],
    ['ADVERSARIAL CRLF CSS hex image-set(//)', '<svg viewBox="0 0 10 10"><rect style="background: i\\6d\r\nage-set(\'https://evil.com/a.png\')" width="5" height="5"/></svg>'],
    ['ADVERSARIAL CRLF presentation attr url', '<svg viewBox="0 0 10 10"><rect fill="u\\72\r\nl(https://evil.com/x)" width="5" height="5"/></svg>'],
    ['ADVERSARIAL closing-tag onclick smuggling', '<svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg onclick="alert(1)">'],
    ['ADVERSARIAL closing </g onclick> smuggling', '<svg viewBox="0 0 10 10"><g></g onclick="alert(1)"></svg>'],
    ['ADVERSARIAL data: space ;base64', '<svg viewBox="0 0 10 10"><rect style="background: data: ;base64,PHNjcmlwdD4=" width="5" height="5"/></svg>'],
    ['ADVERSARIAL data: tab ,', '<svg viewBox="0 0 10 10"><rect style="background: data:\t,hello" width="5" height="5"/></svg>'],
    ['ADVERSARIAL <style> CSS src(//)', '<svg viewBox="0 0 10 10"><style>rect { background: src("//evil.com/x.png"); }</style><rect width="5" height="5"/></svg>'],
    ['ADVERSARIAL inline style CSS src(//)', '<svg viewBox="0 0 10 10"><rect style="background: src(\'//evil.com/x.png\')" width="5" height="5"/></svg>'],
    ['ADVERSARIAL non-alpha on-click', '<svg viewBox="0 0 10 10"><rect on-click="alert(1)" width="5" height="5"/></svg>'],
    ['ADVERSARIAL non-alpha on3d', '<svg viewBox="0 0 10 10"><rect on3d="alert(1)" width="5" height="5"/></svg>'],
  ];

  for (const [label, payload] of criticalAttacks) {
    assert.throws(
      () => sanitizeSvgXml(payload),
      /security violation/i,
      `sanitizeSvgXml MUST reject ${label}`,
    );
    assert.throws(
      () => new SvgMobject(payload),
      /security violation/i,
      `new SvgMobject MUST reject ${label}`,
    );
  }

  // Benign <style> block still passes cleanly
  const benignStyleSvg = '<svg viewBox="0 0 20 20"><style>.box { fill: #EAB308; }</style><rect width="10" height="10" fill="#EAB308"/></svg>';
  assert.equal(new SvgMobject(benignStyleSvg).getPaths().length, 1);

  // [CRITICAL-4] Deep <g> nesting DoS rejected via maxDepth (default 128) & iterative traversal handles custom high depth
  const makeNestedSvg = (depth) => (
    `<svg viewBox="0 0 10 10">${'<g>'.repeat(depth)}<rect width="5" height="5" fill="#fff"/>${'</g>'.repeat(depth)}</svg>`
  );
  assert.throws(
    () => parseSvgDocument(makeNestedSvg(200)),
    RangeError,
    'Default maxDepth=128 must reject 200-deep nested <g>',
  );
  assert.throws(
    () => parseSvgDocument(makeNestedSvg(15), { maxDepth: 10 }),
    RangeError,
    'Custom maxDepth=10 must reject 15-deep nested <g>',
  );
  // Iterative indexTree/walk handles deep valid tree without RangeError stack overflow
  const deepValid = parseSvgDocument(makeNestedSvg(600), { maxDepth: 700, maxNodes: 2000 });
  assert.equal(deepValid.paths.length, 1);
});

// ============================================================================
// 8. Regression Suite — ALL 7 HIGH Fixes (Mesh3D & SvgMobject)
// ============================================================================

function computeSignedVolumeMesh3D(mesh) {
  const verts = mesh.vertices;
  let vol6 = 0;
  for (const f of mesh.faces) {
    for (let k = 1; k < f.length - 1; k++) {
      const i0 = f[0] * 3;
      const i1 = f[k] * 3;
      const i2 = f[k + 1] * 3;
      const ax = verts[i0];
      const ay = verts[i0 + 1];
      const az = verts[i0 + 2];
      const bx = verts[i1];
      const by = verts[i1 + 1];
      const bz = verts[i1 + 2];
      const cx = verts[i2];
      const cy = verts[i2 + 1];
      const cz = verts[i2 + 2];
      vol6 += ax * (by * cz - bz * cy)
        + ay * (bz * cx - bx * cz)
        + az * (bx * cy - by * cx);
    }
  }
  return vol6 / 6;
}

test('W9-M4 Regression [HIGH-1..5]: Mesh3D revolve2D pole winding, morph3D UV clear, Material3D normalize, vertices setter, extrude2D concave bevel', () => {
  // [HIGH-1] revolve2D starting pole winding across all 3 axes & Mesh3D.cylinder({ radiusBottom: 0, radiusTop > 0 })
  const invCone = Mesh3D.cylinder({ radiusBottom: 0, radiusTop: 1.2, height: 2.4, radialSegments: 24 });
  const invConeVol = computeSignedVolumeMesh3D(invCone);
  const expectedConeVol = (Math.PI * 1.2 * 1.2 * 2.4) / 3;
  assert.ok(
    invConeVol > expectedConeVol * 0.9 && invConeVol < expectedConeVol * 1.05,
    `Mesh3D.cylinder({ radiusBottom: 0 }) must have positive signed volume ~${expectedConeVol.toFixed(3)}, got ${invConeVol.toFixed(3)}`,
  );

  for (const ax of ['x', 'y', 'z']) {
    const bicone = revolve2D([[0, -1], [1, 0], [0, 1]], { axis: ax, segments: 24 });
    const vol = computeSignedVolumeMesh3D(bicone);
    const expected = (2 * Math.PI * 1 * 1 * 1) / 3;
    assert.ok(
      vol > expected * 0.9 && vol < expected * 1.05,
      `revolve2D starting+ending pole on axis="${ax}" must have positive volume ~${expected.toFixed(3)}, got ${vol.toFixed(3)}`,
    );
    // Every face normal must point outward from origin
    const norms = bicone.computeFaceNormals();
    for (let fi = 0; fi < bicone.faces.length; fi++) {
      const f = bicone.faces[fi];
      const c = [0, 0, 0];
      for (const idx of f) {
        const v = bicone.getVertex(idx);
        c[0] += v[0] / f.length;
        c[1] += v[1] / f.length;
        c[2] += v[2] / f.length;
      }
      const dot = c[0] * norms[fi][0] + c[1] * norms[fi][1] + c[2] * norms[fi][2];
      assert.ok(dot > 0, `revolve2D axis="${ax}" face[${fi}] normal must point outward, got dot=${dot}`);
    }
  }

  // [HIGH-2] morph3D UV mesh -> larger no-UV mesh & same-topology no-UV mesh clears target._uvs = null
  const stage = new Stage();
  const tl = new Timeline({ fps: 60, duration: 1 });
  const vp = new Viewport3D({ width: 600, height: 400 });
  const uvBox = Mesh3D.box({ id: 'uv_box', width: 2, height: 2, depth: 2 });
  assert.ok(uvBox.uvs !== null);
  const sphTmp = Mesh3D.sphere({ radius: 1.2, widthSegments: 8, heightSegments: 6 });
  const noUvLarge = new Mesh3D({
    id: 'no_uv_large',
    vertices: sphTmp.getVertices(),
    faces: sphTmp.faces,
    uvs: null,
  });
  vp.add3D(uvBox);
  stage.add(vp);
  tl.registerRoot(stage.root);
  morph3D(tl, uvBox, noUvLarge, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();
  tl.evaluateFrame(30);
  assert.equal(uvBox.uvs, null, 'morph3D UV mesh -> larger no-UV mesh must clear target._uvs to null');
  assert.doesNotThrow(() => uvBox.copy());
  assert.doesNotThrow(() => uvBox.subdivide({ scheme: 'loop', levels: 1 }));

  // Same-topology UV mesh -> no-UV mesh also clears target._uvs to null
  const stage2 = new Stage();
  const tl2 = new Timeline({ fps: 60, duration: 1 });
  const vp2 = new Viewport3D({ width: 600, height: 400 });
  const uvBox2 = Mesh3D.box({ id: 'uv_box2', width: 2, height: 2, depth: 2 });
  const noUvBox2 = new Mesh3D({
    id: 'no_uv_box2',
    vertices: uvBox2.getVertices(),
    faces: uvBox2.faces,
    uvs: null,
  });
  vp2.add3D(uvBox2);
  stage2.add(vp2);
  tl2.registerRoot(stage2.root);
  morph3D(tl2, uvBox2, noUvBox2, { at: 0, duration: 1, ease: 'linear' });
  tl2.bake();
  tl2.evaluateFrame(30);
  assert.equal(uvBox2.uvs, null, 'morph3D same-topology UV mesh -> no-UV mesh must clear target._uvs to null');
  assert.doesNotThrow(() => uvBox2.copy());

  // [HIGH-3] Material3D.evaluateFaceColor unit-normalizes viewDir & lightDir and handles zero vectors safely
  const phong = new Material3D({ shader: 'phong', color: '#60A5FA', specular: 0.6, shininess: 16 });
  const colUnit = phong.evaluateFaceColor([0, 0, 1], [0, 0, 1], [0.6, 0.8, 0]);
  const colScaled = phong.evaluateFaceColor([0, 0, 1], [0, 0, 10], [3, 4, 0]);
  assert.equal(colScaled, colUnit, 'evaluateFaceColor must unit-normalize non-unit viewDir and lightDir');
  const colZero = phong.evaluateFaceColor([0, 0, 1], [0, 0, 0], [0, 0, 0]);
  assert.match(colZero, /^rgb\(\d+, \d+, \d+\)$/, 'evaluateFaceColor must fallback safely on zero viewDir/lightDir');

  // [HIGH-4] Mesh3D.vertices setter validates face indices & clears mismatched _uvs; collectDrawItems guards projVis !== 1
  const box = Mesh3D.box({ width: 2, height: 2, depth: 2 });
  assert.throws(
    () => { box.vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0]]; },
    RangeError,
    'Mesh3D.vertices setter must reject vertex count smaller than existing face indices',
  );
  const extraVerts = [...box.getVertices(), [0, 0, 2]];
  box.vertices = extraVerts;
  assert.equal(box.getVertexCount(), 9);
  assert.equal(box.uvs, null, 'Mesh3D.vertices setter must clear _uvs when vertex count changes');
  // Out-of-bounds face index if manually mutated never emits NaN points
  const guardMesh = Mesh3D.box({ width: 2, height: 2, depth: 2 });
  guardMesh.faces.push([0, 1, 999]);
  const guardVp = new Viewport3D({ width: 400, height: 400 });
  guardVp.add3D(guardMesh);
  const items = guardVp.collectSortedDrawItems(0);
  assert.equal(items.length, 6, 'collectDrawItems must skip face with out-of-bounds vertex index (projVis !== 1)');

  // [HIGH-5] extrude2D bevel on thin concave C-shape and L-shape with modest AND huge bevels
  const thinC = [
    [0, 0], [100, 0], [100, 20], [20, 20],
    [20, 80], [100, 80], [100, 100], [0, 100],
  ];
  const thinL = [
    [0, 0], [100, 0], [100, 18], [18, 18], [18, 100], [0, 100],
  ];
  for (const [name, poly] of [['C-shape', thinC], ['L-shape', thinL]]) {
    for (const bev of [0.04, 0.25, 2.0]) {
      const m = extrude2D(poly, { depth: 0.5, bevel: bev, bevelSegments: 2, scale: 0.01 });
      const vol = computeSignedVolumeMesh3D(m);
      assert.ok(vol > 0, `extrude2D ${name} bevel=${bev} must have positive signed volume, got ${vol}`);
      const norms = m.computeFaceNormals();
      const bounds = m.computeBounds3D();
      const zMax = bounds.max[2];
      const zMin = bounds.min[2];
      for (let fi = 0; fi < m.faces.length; fi++) {
        const f = m.faces[fi];
        const zs = f.map((idx) => m.getVertex(idx)[2]);
        if (zs.every((z) => Math.abs(z - zMax) < 1e-6)) {
          assert.ok(norms[fi][2] > 0.99, `extrude2D ${name} bevel=${bev} front cap face[${fi}] inverted nz=${norms[fi][2]}`);
        } else if (zs.every((z) => Math.abs(z - zMin) < 1e-6)) {
          assert.ok(norms[fi][2] < -0.99, `extrude2D ${name} bevel=${bev} back cap face[${fi}] inverted nz=${norms[fi][2]}`);
        }
      }
    }
  }
  // Acute reflex polygon (< 10 deg) with bevelSegments=4 and tiny-scale beveled polygon
  const acuteReflex = [[0, 0], [100, 0], [100, 100], [52, 100], [50, 5], [48, 100], [0, 100]];
  for (const bev of [0.05, 0.5, 4.0]) {
    const am = extrude2D(acuteReflex, { depth: 0.5, bevel: bev, bevelSegments: 4, scale: 0.01 });
    assert.ok(computeSignedVolumeMesh3D(am) > 0, `Acute reflex extrude2D bevel=${bev} must have positive volume`);
  }
  const tinyBev = extrude2D([[0, 0], [10, 0], [10, 10], [0, 10]], { depth: 0.01, bevel: 0.002, bevelSegments: 2, scale: 0.0001 });
  assert.ok(computeSignedVolumeMesh3D(tinyBev) > 0 && tinyBev.getVertexCount() > 8, 'Tiny-scale beveled extrude2D must preserve bevel rings');
});

test('W9-M4 Regression [HIGH-6..7]: SVG HSL/CSS4 colors, 148 W3C named colors & transformed objectBoundingBox gradients', () => {
  // [HIGH-6] hsl(), hsla(), CSS Color 4 space-separated rgb()/hsl(), and W3C SVG 1.1 named colors in gradient stops
  const colorSvg = `
    <svg viewBox="0 0 100 100">
      <defs>
        <linearGradient id="cGrad">
          <stop offset="0%" stop-color="hsl(0, 100%, 50%)" stop-opacity="0.5"/>
          <stop offset="25%" stop-color="hsla(120deg, 100%, 50%, 0.8)"/>
          <stop offset="50%" stop-color="rgb(0 0 255 / 50%)"/>
          <stop offset="75%" stop-color="hsl(0.5turn 100% 50% / 0.75)"/>
          <stop offset="100%" stop-color="cornflowerblue" stop-opacity="0.5"/>
        </linearGradient>
      </defs>
      <rect id="r1" width="100" height="100" fill="url(#cGrad)"/>
      <circle id="c1" cx="50" cy="50" r="20" fill="rebeccapurple" stroke="lightgoldenrodyellow"/>
      <circle id="c2" cx="50" cy="50" r="10" fill="darkslategray" stroke="mediumaquamarine"/>
    </svg>
  `;
  const mob = new SvgMobject(colorSvg);
  const stops = mob.getPath('r1').fill.stops;
  assert.equal(stops.length, 5);
  assert.equal(stops[0].color, 'rgba(255, 0, 0, 0.5)');
  assert.equal(stops[1].color, 'rgba(0, 255, 0, 0.8)');
  assert.equal(stops[2].color, 'rgba(0, 0, 255, 0.5)');
  assert.equal(stops[3].color, 'rgba(0, 255, 255, 0.75)');
  assert.equal(stops[4].color, 'rgba(100, 149, 237, 0.5)');
  assert.equal(mob.getPath('c1').fill, '#663399');
  assert.equal(mob.getPath('c1').stroke, '#fafad2');
  assert.equal(mob.getPath('c2').fill, '#2f4f4f');
  assert.equal(mob.getPath('c2').stroke, '#66cdaa');

  // [HIGH-7] Transformed objectBoundingBox gradients (rotate, scale(-1,1), skewX) emit exact userSpaceOnUse coords
  const rotGradSvg = `
    <svg viewBox="0 0 100 100">
      <defs>
        <linearGradient id="rb" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#ff0000"/>
          <stop offset="100%" stop-color="#0000ff"/>
        </linearGradient>
        <radialGradient id="rad" cx="0.25" cy="0.5" r="0.5">
          <stop offset="0%" stop-color="#ff0000"/>
          <stop offset="100%" stop-color="#0000ff"/>
        </radialGradient>
      </defs>
      <rect id="rot90" x="0" y="0" width="100" height="100" fill="url(#rb)" transform="rotate(90, 50, 50)"/>
      <rect id="flipX" x="0" y="0" width="100" height="100" fill="url(#rb)" transform="translate(100, 0) scale(-1, 1)"/>
      <rect id="skewed" x="0" y="0" width="100" height="100" fill="url(#rb)" transform="skewY(45)"/>
      <rect id="rotRad" x="0" y="0" width="100" height="100" fill="url(#rad)" transform="rotate(90, 50, 50)"/>
    </svg>
  `;
  const doc = parseSvgDocument(rotGradSvg, { center: false });
  const byId = Object.fromEntries(doc.paths.map((p) => [p.svgId, p]));

  // rotate(90, 50, 50): (0,0) -> (100,0) TOP, (100,0) -> (100,100) BOTTOM
  assert.equal(byId.rot90.fill.units, 'userSpaceOnUse');
  assert.ok(Math.abs(byId.rot90.fill.y0 - 0) < 1e-6 && Math.abs(byId.rot90.fill.y1 - 100) < 1e-6);

  // scale(-1, 1) + translate(100, 0): (0,0) -> (100,0) RIGHT, (100,0) -> (0,0) LEFT
  assert.equal(byId.flipX.fill.units, 'userSpaceOnUse');
  assert.ok(Math.abs(byId.flipX.fill.x0 - 100) < 1e-6 && Math.abs(byId.flipX.fill.x1 - 0) < 1e-6);

  // skewY(45): (0,0) -> (0,0), (100,0) -> (100,100)
  assert.equal(byId.skewed.fill.units, 'userSpaceOnUse');
  assert.ok(Math.abs(byId.skewed.fill.x1 - 100) < 1e-6 && Math.abs(byId.skewed.fill.y1 - 100) < 1e-6);

  // radialGradient rotate(90, 50, 50): center (25, 50) -> (50, 25)
  assert.equal(byId.rotRad.fill.units, 'userSpaceOnUse');
  assert.ok(Math.abs(byId.rotRad.fill.x1 - 50) < 1e-6 && Math.abs(byId.rotRad.fill.y1 - 25) < 1e-6);
});

// ============================================================================
// 9. Regression Suite — ALL 11 MEDIUM Fixes
// ============================================================================

test('W9-M4 Regression [MEDIUM-1..11]: culling, negative scale, XML strictness, !important, CSS units, paint fallback, auditor opacity, morph3D/interpolate, nested <svg>, material validation, subdivision', () => {
  // [MEDIUM-1] mat.doubleSided === false triggers backface culling
  const vpCull = new Viewport3D({ width: 500, height: 500 });
  const singleSidedBox = Mesh3D.box({
    width: 2, height: 2, depth: 2,
    cullBackfaces: false,
    material: new Material3D({ shader: 'lambert', doubleSided: false }),
  });
  vpCull.add3D(singleSidedBox);
  const culledItems = vpCull.collectSortedDrawItems(0);
  assert.ok(culledItems.length <= 3 && culledItems.length >= 1, `doubleSided:false must cull backfaces, got ${culledItems.length}`);

  // [MEDIUM-2] Negative scale sx*sy*sz < 0 negates normals before culling & shading
  const vpNeg = new Viewport3D({ width: 500, height: 500 });
  const mirroredBox = Mesh3D.box({
    width: 2, height: 2, depth: 2,
    scale: [-1, 1, 1],
    cullBackfaces: true,
    material: new Material3D({ shader: 'lambert', color: '#FFFFFF', doubleSided: false }),
  });
  vpNeg.add3D(mirroredBox);
  const mirroredItems = vpNeg.collectSortedDrawItems(0);
  assert.ok(mirroredItems.length >= 1 && mirroredItems.length <= 3, `Mirrored box with backface culling must keep front faces, got ${mirroredItems.length}`);
  // Front-facing faces of mirrored box must be closer to camera than center (not back faces!)
  const unmirroredVp = new Viewport3D({ width: 500, height: 500 });
  unmirroredVp.add3D(Mesh3D.box({
    width: 2, height: 2, depth: 2,
    cullBackfaces: true,
    material: new Material3D({ shader: 'lambert', color: '#FFFFFF', doubleSided: false }),
  }));
  const normalItems = unmirroredVp.collectSortedDrawItems(0);
  assert.equal(mirroredItems.length, normalItems.length);
  const avgDepthMir = mirroredItems.reduce((s, it) => s + it.depth, 0) / mirroredItems.length;
  const avgDepthNorm = normalItems.reduce((s, it) => s + it.depth, 0) / normalItems.length;
  assert.ok(Math.abs(avgDepthMir - avgDepthNorm) < 1e-6, 'Mirrored box must keep exact front faces, not inside-out back faces');

  // [MEDIUM-3] Unclosed tags, mismatched closing tags, trailing closing tags throw SyntaxError
  assert.throws(() => parseSvgDocument('<svg><g><rect width="5" height="5"/></svg>'), SyntaxError);
  assert.throws(() => parseSvgDocument('<svg><g><rect width="5" height="5"/></g>'), SyntaxError);
  assert.throws(() => parseSvgDocument('<svg><rect width="5" height="5"/></svg></svg>'), SyntaxError);
  assert.throws(() => parseSvgDocument('<svg><g></svg></g>'), SyntaxError);

  // [MEDIUM-4] Strip !important in parseInlineStyle
  const impMob = new SvgMobject('<svg viewBox="0 0 10 10"><rect id="r" width="5" height="5" style="fill: #EAB308 !important; stroke: #60A5FA !IMPORTANT; stroke-width: 2 !important"/></svg>');
  assert.equal(impMob.getPath('r').fill, '#eab308');
  assert.equal(impMob.getPath('r').stroke, '#60a5fa');
  assert.equal(impMob.getPath('r').strokeWidth, 2);

  // [MEDIUM-5] CSS physical units, ignore % on root <svg width/height> without viewBox, % in userSpaceOnUse gradients
  const unitDoc = parseSvgDocument('<svg width="2in" height="72pt"><rect id="u" x="0" y="0" width="2.54cm" height="25.4mm" stroke="#fff" stroke-width="1pc"/></svg>', { center: false });
  assert.ok(Math.abs(unitDoc.viewBox.width - 192) < 1e-6);
  assert.ok(Math.abs(unitDoc.viewBox.height - 96) < 1e-6);
  const uXs = unitDoc.paths[0].segments.flat().map((p) => p.x);
  const uYs = unitDoc.paths[0].segments.flat().map((p) => p.y);
  assert.ok(Math.abs(Math.max(...uXs) - 96) < 1e-6, '2.54cm must equal 96px');
  assert.ok(Math.abs(Math.max(...uYs) - 96) < 1e-6, '25.4mm must equal 96px');
  assert.ok(Math.abs(unitDoc.paths[0].strokeWidth - 16) < 1e-6, '1pc must equal 16px');

  const pctRootDoc = parseSvgDocument('<svg width="100%" height="100%"><rect x="10" y="20" width="40" height="60" fill="#fff"/></svg>');
  assert.ok(Math.abs(pctRootDoc.viewBox.width - 40) < 1e-6 && Math.abs(pctRootDoc.viewBox.height - 60) < 1e-6);

  const pctUserGrad = parseSvgDocument(`
    <svg viewBox="0 0 200 100">
      <defs>
        <linearGradient id="ug" gradientUnits="userSpaceOnUse" x1="10%" y1="20%" x2="90%" y2="80%">
          <stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/>
        </linearGradient>
      </defs>
      <rect width="200" height="100" fill="url(#ug)"/>
    </svg>
  `, { center: false });
  assert.ok(Math.abs(pctUserGrad.paths[0].fill.x0 - 20) < 1e-6);
  assert.ok(Math.abs(pctUserGrad.paths[0].fill.y0 - 20) < 1e-6);
  assert.ok(Math.abs(pctUserGrad.paths[0].fill.x1 - 180) < 1e-6);
  assert.ok(Math.abs(pctUserGrad.paths[0].fill.y1 - 80) < 1e-6);

  // [MEDIUM-6] SVG paint fallback syntax url(#id) fallbackColor
  const fbMob = new SvgMobject(`
    <svg viewBox="0 0 100 100">
      <defs>
        <linearGradient id="present"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
      </defs>
      <rect id="ok" width="50" height="50" fill="url(#present) #EAB308"/>
      <rect id="miss" width="50" height="50" fill="url(#missing) #EAB308"/>
      <rect id="missNone" width="50" height="50" fill="url(#missing) none"/>
    </svg>
  `);
  assert.equal(isGradientDescriptor(fbMob.getPath('ok').fill), true);
  assert.equal(fbMob.getPath('miss').fill, '#eab308');
  assert.equal(fbMob.getPath('missNone').fill, null);

  // [MEDIUM-7] VisualAuditor ignores Mesh3D accents when combinedOpacity <= 0.05
  const opStage = new Stage();
  const opVp = new Viewport3D({ width: 520, height: 420 });
  opVp.add3D(
    Mesh3D.box({ opacity: 0, material: new Material3D({ shader: 'phong', color: '#EAB308', showEdges: true, edgeColor: '#F87171' }) }),
    Mesh3D.sphere({ opacity: 0.1, material: new Material3D({ shader: 'wireframe', opacity: 0.2, wireframeColor: '#14B8A6' }) }),
    Mesh3D.box({ material: new Material3D({ shader: 'phong', color: '#60A5FA' }) }),
  );
  opStage.add(opVp);
  const opAudit = auditSceneGeometry(opStage, { frames: [0] });
  assert.equal(
    opAudit.violations.some((v) => v.rule === 'accent-budget'),
    false,
    'VisualAuditor must ignore Mesh3D chromatic colors when obj.opacity * mat.opacity <= 0.05',
  );

  // [MEDIUM-8] Mesh3D.interpolate blends emissive; morph3D transitions shader, texture, cullBackfaces, layerBias
  const mA = Mesh3D.box({
    layerBias: 0,
    cullBackfaces: false,
    material: new Material3D({ shader: 'lambert', texture: null, emissive: '#000000', color: '#EAB308' }),
  });
  const mB = Mesh3D.box({
    layerBias: 10,
    cullBackfaces: true,
    material: new Material3D({ shader: 'toon', texture: 'checker', emissive: '#60A5FA', color: '#60A5FA' }),
  });
  const midInterp = Mesh3D.interpolate(mA, mB, 0.5);
  assert.equal(midInterp.material.emissive, 'rgb(48, 83, 125)', 'Mesh3D.interpolate must blend mat.emissive');

  const mStage = new Stage();
  const mTl = new Timeline({ fps: 60, duration: 1 });
  const mVp = new Viewport3D({ width: 400, height: 400 });
  mVp.add3D(mA);
  mStage.add(mVp);
  mTl.registerRoot(mStage.root);
  morph3D(mTl, mA, mB, { at: 0, duration: 1, ease: 'linear' });
  mTl.bake();
  mTl.evaluateFrame(15); // t=0.25
  assert.equal(mA.material.shader, 'lambert');
  assert.equal(mA.material.texture, null);
  assert.equal(mA.cullBackfaces, false);
  assert.ok(Math.abs(mA.layerBias - 2.5) < 1e-6);
  mTl.evaluateFrame(45); // t=0.75
  assert.equal(mA.material.shader, 'toon');
  assert.equal(mA.material.texture, 'checker');
  assert.equal(mA.cullBackfaces, true);
  assert.ok(Math.abs(mA.layerBias - 7.5) < 1e-6);

  // [MEDIUM-9] Direct nested <svg> applies x, y, width, height, viewBox (including percentage units)
  const nestedSvgDoc = parseSvgDocument(`
    <svg viewBox="0 0 100 100">
      <svg x="20" y="30" width="40" height="40" viewBox="0 0 10 10">
        <rect id="inner" x="0" y="0" width="10" height="10" fill="#fff"/>
      </svg>
    </svg>
  `, { center: false });
  const nXs = nestedSvgDoc.paths[0].segments.flat().map((p) => p.x);
  const nYs = nestedSvgDoc.paths[0].segments.flat().map((p) => p.y);
  assert.ok(Math.abs(Math.min(...nXs) - 20) < 1e-6 && Math.abs(Math.max(...nXs) - 60) < 1e-6);
  assert.ok(Math.abs(Math.min(...nYs) - 30) < 1e-6 && Math.abs(Math.max(...nYs) - 70) < 1e-6);

  const pctNestedDoc = parseSvgDocument(`
    <svg viewBox="0 0 200 100">
      <svg x="10%" y="20%" width="50%" height="50%" viewBox="0 0 10 10" preserveAspectRatio="none">
        <rect id="innerPct" x="0" y="0" width="10" height="10" fill="#fff"/>
      </svg>
    </svg>
  `, { center: false });
  const pnNestedXs = pctNestedDoc.paths[0].segments.flat().map((p) => p.x);
  const pnNestedYs = pctNestedDoc.paths[0].segments.flat().map((p) => p.y);
  assert.ok(Math.abs(Math.min(...pnNestedXs) - 20) < 1e-6 && Math.abs(Math.max(...pnNestedXs) - 120) < 1e-6);
  assert.ok(Math.abs(Math.min(...pnNestedYs) - 20) < 1e-6 && Math.abs(Math.max(...pnNestedYs) - 70) < 1e-6);

  // [MEDIUM-10] Mesh3D throws TypeError for invalid opts.material
  const triVerts = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
  const triFaces = [[0, 1, 2]];
  assert.throws(() => new Mesh3D({ vertices: triVerts, faces: triFaces, material: 'phong' }), TypeError);
  assert.throws(() => new Mesh3D({ vertices: triVerts, faces: triFaces, material: 123 }), TypeError);
  assert.throws(() => new Mesh3D({ vertices: triVerts, faces: triFaces, material: [] }), TypeError);

  // [MEDIUM-11] Catmull-Clark n<3 convex guard & symmetric non-manifold boundaryNbs.length > 2 in Loop & CC
  // Two coincident triangles forming a 2-edge pinch at vertex 0 (n=2, 0 boundary edges)
  const pinchMesh = new Mesh3D({
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    faces: [[0, 1, 2], [0, 2, 1]],
  });
  const pinchCC = pinchMesh.subdivide({ scheme: 'catmull-clark', levels: 1 });
  const pv0 = pinchCC.getVertex(0);
  assert.ok(
    pv0[0] >= -1e-9 && pv0[1] >= -1e-9 && pv0[0] + pv0[1] <= 1 + 1e-9,
    `Catmull-Clark n<3 vertex must remain inside convex hull, got ${JSON.stringify(pv0)}`,
  );

  // Non-manifold vertex 0 shared by 3 boundary wings -> order-independent symmetric position
  const wingsA = new Mesh3D({
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0, 0, 1]],
    faces: [[0, 1, 2], [0, 3, 4], [0, 5, 1]],
  });
  const wingsB = new Mesh3D({
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0, 0, 1]],
    faces: [[0, 5, 1], [0, 3, 4], [0, 1, 2]],
  });
  const wLoopA = wingsA.subdivide({ scheme: 'loop', levels: 1 }).getVertex(0);
  const wLoopB = wingsB.subdivide({ scheme: 'loop', levels: 1 }).getVertex(0);
  const wCcA = wingsA.subdivide({ scheme: 'catmull-clark', levels: 1 }).getVertex(0);
  const wCcB = wingsB.subdivide({ scheme: 'catmull-clark', levels: 1 }).getVertex(0);
  for (let d = 0; d < 3; d++) {
    assert.ok(Math.abs(wLoopA[d] - wLoopB[d]) < 1e-12, 'Loop non-manifold boundary rule must be order-independent');
    assert.ok(Math.abs(wCcA[d] - wCcB[d]) < 1e-12, 'Catmull-Clark non-manifold boundary rule must be order-independent');
  }
});

// ============================================================================
// 10. Regression Suite — ALL 11 LOW Fixes + VectorPath strokeWidth === 0
// ============================================================================

test('W9-M4 Regression [LOW-1..11 + StrokeWidth=0]: visibility inherit, nested <use> id, cap errors, OBJ vn/seams, revolve2D partial/neg, getPath index, rect ry=0, morph face isolation, trimmed href, radial userSpace defaults, preserveAspectRatio, strokeWidth=0', () => {
  // [LOW-1] visibility="inherit" preserves parent visibility="hidden"
  const visMob = new SvgMobject(`
    <svg viewBox="0 0 100 100">
      <g visibility="hidden">
        <rect id="stillHidden" width="10" height="10" visibility="inherit"/>
        <rect id="overrideVis" width="10" height="10" visibility="visible"/>
      </g>
    </svg>
  `);
  assert.equal(visMob.getPath('stillHidden'), null);
  assert.ok(visMob.getPath('overrideVis') instanceof VectorPath);

  // [LOW-2] Preserve outermost <use id> across nested <use> chains
  const chainMob = new SvgMobject(`
    <svg viewBox="0 0 100 100">
      <defs>
        <circle id="leaf" cx="10" cy="10" r="5"/>
        <use id="mid" href="#leaf" x="10"/>
      </defs>
      <use id="outer" href="#mid" y="20"/>
    </svg>
  `);
  assert.ok(chainMob.getPath('outer') instanceof VectorPath);
  assert.equal(chainMob.getPath('outer').svgId, 'outer');

  // [LOW-3] Invalid cap options throw RangeError
  const tinySvg = '<svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>';
  assert.throws(() => sanitizeSvgXml(tinySvg, { maxBytes: 0 }), RangeError);
  assert.throws(() => sanitizeSvgXml(tinySvg, { maxBytes: -5 }), RangeError);
  assert.throws(() => parseSvgDocument(tinySvg, { maxNodes: 0 }), RangeError);
  assert.throws(() => parseSvgDocument(tinySvg, { maxDepth: 0 }), RangeError);
  assert.throws(() => parseSvgDocument(tinySvg, { maxUseDepth: 0 }), RangeError);
  assert.throws(() => parseSvgDocument(tinySvg, { maxUseExpansions: 0 }), RangeError);

  // [LOW-4] parseObjMesh validates vn tokens & splits vertices at UV seams
  assert.throws(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nf 1//9 2//1 3//1\n'), RangeError);
  assert.throws(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1//abc 2//1 3//1\n'), RangeError);
  assert.throws(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 NaN 1\nf 1//1 2//1 3//1\n'), RangeError);

  const seamObj = parseObjMesh(`
    v 0 0 0
    v 1 0 0
    v 1 1 0
    v 0 1 0
    vt 0 0
    vt 0.5 0
    vt 0.5 1
    vt 1 0
    vt 1 1
    f 1/1 2/2 3/3
    f 1/4 3/3 4/5
  `);
  assert.equal(seamObj.getVertexCount(), 5, 'Conflicting vt on vertex 1 must split into 5th vertex');
  assert.deepEqual(seamObj.getUv(seamObj.faces[0][0]), [0, 0]);
  assert.deepEqual(seamObj.getUv(seamObj.faces[1][0]), [1, 0]);

  // [LOW-5] Partial-angle revolve2D capEnds:true & negative angle winding flip
  const halfCyl = revolve2D([[1, -1], [1, 1]], { segments: 12, angle: Math.PI, axis: 'z', capEnds: true });
  assert.equal(computePolyhedronTopology(halfCyl.getVertices(), halfCyl.faces).eulerCharacteristic, 2);
  const halfVol = computeSignedVolumeMesh3D(halfCyl);
  const expHalfVol = Math.PI * 1 * 1 * 2 * 0.5;
  assert.ok(halfVol > expHalfVol * 0.85 && halfVol < expHalfVol * 1.05, `Partial revolve2D volume=${halfVol.toFixed(3)}, expected ~${expHalfVol.toFixed(3)}`);

  const negFull = revolve2D([[1, -1], [1, 1]], { segments: 16, angle: -Math.PI * 2, axis: 'z', capEnds: true });
  assert.ok(computeSignedVolumeMesh3D(negFull) > 5.0, 'Negative full-turn revolve2D must have positive signed volume');
  const negHalf = revolve2D([[1, -1], [1, 1]], { segments: 12, angle: -Math.PI, axis: 'z', capEnds: true });
  assert.equal(computePolyhedronTopology(negHalf.getVertices(), negHalf.faces).eulerCharacteristic, 2);
  assert.ok(computeSignedVolumeMesh3D(negHalf) > 2.5, 'Negative partial revolve2D with capEnds must have positive signed volume');
  for (const ax of ['x', 'y', 'z']) {
    const partialTorus = revolve2D([[1, -0.5], [2, -0.5], [2, 0.5], [1, 0.5], [1, -0.5]], { segments: 12, angle: Math.PI, axis: ax, capEnds: true });
    const pVol = computeSignedVolumeMesh3D(partialTorus);
    const expPVol = 1.5 * Math.PI;
    assert.ok(pVol > expPVol * 0.85 && pVol < expPVol * 1.05, `Partial closed-profile revolve2D axis="${ax}" vol=${pVol.toFixed(3)}, expected ~${expPVol.toFixed(3)}`);
  }

  // [LOW-6] SvgMobject.getPath(index) indexes getPaths()[index] even with non-VectorPath children
  const idxMob = new SvgMobject('<svg viewBox="0 0 100 100"><rect id="r0" width="10" height="10"/><circle id="c1" cx="50" cy="50" r="10"/></svg>');
  const dummyGrp = new Group();
  idxMob.children.unshift(dummyGrp);
  assert.strictEqual(idxMob.getPath(0), idxMob.getPath('r0'));
  assert.strictEqual(idxMob.getPath(1), idxMob.getPath('c1'));
  assert.equal(idxMob.getPath(2), null);

  // [LOW-7] <rect rx="15" ry="0"> must keep sharp corners (4 line segs), while <rect rx="15"> rounds both (8 segs)
  const rectDoc = parseSvgDocument(`
    <svg viewBox="0 0 100 100">
      <rect id="sharp" x="0" y="0" width="80" height="60" rx="15" ry="0"/>
      <rect id="round" x="0" y="0" width="80" height="60" rx="15"/>
    </svg>
  `);
  const rectById = Object.fromEntries(rectDoc.paths.map((p) => [p.svgId, p]));
  assert.equal(rectById.sharp.segments.length, 4, 'Explicit ry="0" must produce sharp 4-segment rect');
  assert.equal(rectById.round.segments.length, 8, 'Omitted ry with rx="15" must inherit ry=15 (8-segment rounded rect)');

  // [LOW-8] External mutation of target.faces after morph3D must not corrupt cachedMorphFaces
  const fStage = new Stage();
  const fTl = new Timeline({ fps: 60, duration: 1 });
  const fVp = new Viewport3D({ width: 400, height: 400 });
  const fBox = Mesh3D.box({ width: 2, height: 2, depth: 2 });
  const fSph = Mesh3D.sphere({ radius: 1, widthSegments: 8, heightSegments: 6 });
  fVp.add3D(fBox);
  fStage.add(fVp);
  fTl.registerRoot(fStage.root);
  morph3D(fTl, fBox, fSph, { at: 0, duration: 1, ease: 'linear' });
  fTl.bake();
  fTl.evaluateFrame(30);
  const origFace0 = [...fBox.faces[0]];
  fBox.faces[0][0] = 999; // hostile external mutation
  fTl.evaluateFrame(30);
  assert.deepEqual(fBox.faces[0], origFace0, 'morph3D must isolate cachedMorphFaces from external mutation');

  // [LOW-9] Trimmed whitespace on <use href=" #id ">
  const trimMob = new SvgMobject(`
    <svg viewBox="0 0 100 100">
      <defs><circle id="dot" cx="10" cy="10" r="5"/></defs>
      <use id="u1" href="  #dot  " x="20"/>
    </svg>
  `);
  assert.ok(trimMob.getPath('u1') instanceof VectorPath);

  // [LOW-10] Omitted cx/cy/r on <radialGradient gradientUnits="userSpaceOnUse"> defaults to 50% of root viewBox
  const radDefDoc = parseSvgDocument(`
    <svg viewBox="10 20 200 200">
      <defs>
        <radialGradient id="rg" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/>
        </radialGradient>
      </defs>
      <rect x="10" y="20" width="200" height="200" fill="url(#rg)"/>
    </svg>
  `, { center: false });
  assert.ok(Math.abs(radDefDoc.paths[0].fill.x1 - 110) < 1e-6, 'Default userSpaceOnUse cx must be minX + 0.5*width = 110');
  assert.ok(Math.abs(radDefDoc.paths[0].fill.y1 - 120) < 1e-6, 'Default userSpaceOnUse cy must be minY + 0.5*height = 120');
  assert.ok(Math.abs(radDefDoc.paths[0].fill.r1 - 100) < 1e-6, 'Default userSpaceOnUse r must be 0.5*200 = 100');

  // [LOW-11] preserveAspectRatio="none" (non-uniform) and xMinYMin/xMaxYMax/slice
  const parNoneDoc = parseSvgDocument(
    '<svg viewBox="0 0 100 50" preserveAspectRatio="none"><rect x="0" y="0" width="100" height="50" fill="#fff"/></svg>',
    { fitWidth: 200, fitHeight: 200, center: true },
  );
  const pnXs = parNoneDoc.paths[0].segments.flat().map((p) => p.x);
  const pnYs = parNoneDoc.paths[0].segments.flat().map((p) => p.y);
  assert.ok(Math.abs(Math.max(...pnXs) - Math.min(...pnXs) - 200) < 1e-6);
  assert.ok(Math.abs(Math.max(...pnYs) - Math.min(...pnYs) - 200) < 1e-6);

  const parAlignDoc = parseSvgDocument(
    '<svg viewBox="0 0 100 50"><rect x="0" y="0" width="100" height="50" fill="#fff"/></svg>',
    { fitWidth: 200, fitHeight: 200, center: true, preserveAspectRatio: 'xMinYMin meet' },
  );
  const paYs = parAlignDoc.paths[0].segments.flat().map((p) => p.y);
  assert.ok(Math.abs(Math.min(...paYs) - (-100)) < 1e-6 && Math.abs(Math.max(...paYs) - 0) < 1e-6);

  const parSliceDoc = parseSvgDocument(
    '<svg viewBox="0 0 100 50"><rect x="0" y="0" width="100" height="50" fill="#fff"/></svg>',
    { fitWidth: 200, fitHeight: 200, center: true, preserveAspectRatio: 'xMidYMid slice' },
  );
  const psXs = parSliceDoc.paths[0].segments.flat().map((p) => p.x);
  assert.ok(Math.abs(Math.max(...psXs) - Math.min(...psXs) - 400) < 1e-6);
  assert.throws(
    () => parseSvgDocument('<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>', { fitWidth: 100, fitHeight: 100, preserveAspectRatio: 'invalidPar' }),
    RangeError,
  );

  // [StrokeWidth=0] VectorPath.draw() and SvgMobject with stroke-width="0" NEVER call ctx.stroke()
  let strokeCalls = 0;
  let fillCalls = 0;
  const mockCtx = {
    globalAlpha: 1,
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    bezierCurveTo() {},
    closePath() {},
    fill() { fillCalls++; },
    stroke() { strokeCalls++; },
    setLineDash() {},
  };
  const vpZeroStroke = VectorPath.rect(0, 0, 50, 50, { fill: '#EAB308', stroke: '#ff0000', strokeWidth: 0 });
  vpZeroStroke.draw(mockCtx);
  assert.equal(fillCalls, 1);
  assert.equal(strokeCalls, 0, 'VectorPath with strokeWidth=0 must never call ctx.stroke()');

  const svgZeroStroke = new SvgMobject('<svg viewBox="0 0 50 50"><rect width="50" height="50" fill="#EAB308" stroke="#ff0000" stroke-width="0"/></svg>');
  assert.equal(svgZeroStroke.getPath(0).strokeWidth, 0);
  svgZeroStroke.getPath(0).draw(mockCtx);
  assert.equal(strokeCalls, 0, 'SvgMobject with stroke-width="0" must never call ctx.stroke()');
});
