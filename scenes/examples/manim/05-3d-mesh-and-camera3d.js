/**
 * Tutorial 05 — Pure Canvas2D Viewport3D, Camera3D, Mesh3D Subdivision, extrude2D, revolve2D & Material3D
 *
 * Run in Browser Studio:
 *   node bin/fremion.js studio scenes/examples/manim/05-3d-mesh-and-camera3d.js
 * Visual QA audit:
 *   node bin/fremion.js audit scenes/examples/manim/05-3d-mesh-and-camera3d.js
 */

import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  MathTex,
  Viewport3D,
  Camera3D,
  Material3D,
  Mesh3D,
  extrude2D,
  revolve2D,
  FadeIn,
} from '../../../src/index.js';

export class Mesh3DAndCamera3DScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.26;
    this.stage.radialGlow = 0.04;

    const title = new Title('05 · Lưới 3D Thuần Canvas2D & Camera3D', {
      id: 'tut05_title',
      y: -405,
      fontSize: 40,
    });

    const cam3d = new Camera3D({
      phi: 1.12,
      theta: -0.65,
      distance: 10.2,
      scalePx: 118,
    });
    cam3d.lookAt([0, 0, 0]);
    cam3d.begin3DillusionCameraRotation({
      rate: 0.75,
      originPhi: 1.12,
      originTheta: -0.65,
      amplitudePhi: 0.14,
      amplitudeTheta: 0.24,
    });

    const vp = new Viewport3D({
      id: 'tut05_vp3d',
      x: 0,
      y: -5,
      width: 1200,
      height: 540,
      borderColor: '#27272A',
      borderWidth: 1.5,
      camera3d: cam3d,
    });

    // 1. Catmull-Clark subdivided cube with Phong + Checker texture
    const subCube = Mesh3D.box({ width: 1.85, height: 1.85, depth: 1.85, segments: 1 })
      .subdivide({ scheme: 'catmull-clark', levels: 2 });
    subCube.position = [-3.2, 0, 0];
    subCube.material = new Material3D({
      shader: 'phong',
      color: PALETTE.accentSlate,
      secondaryColor: '#27272A',
      texture: 'checker',
      textureScale: 6,
      specular: 0.55,
      shininess: 32,
    });

    // 2. Extruded 5-point star with bevel & Toon shading
    const starPts = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 115 : 50;
      const a = (i / 10) * Math.PI * 2 - Math.PI * 0.5;
      starPts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    const starMesh = extrude2D(starPts, {
      depth: 0.5,
      bevel: 0.08,
      bevelSegments: 2,
      scale: 0.01,
      position: [0, 0, 0],
      rotation: [0.42, 0.28, 0],
      material: new Material3D({
        shader: 'toon',
        color: PALETTE.accentAmber,
        toonBands: 4,
        showEdges: true,
        edgeColor: '#27272A',
        edgeWidth: 0.8,
      }),
    });

    // 3. Revolved goblet profile with Fresnel rim shader
    const profilePts = [
      [0.05, -0.95],
      [0.65, -0.95],
      [0.24, -0.55],
      [0.22, 0.05],
      [0.72, 0.65],
      [0.82, 0.95],
    ];
    const vaseMesh = revolve2D(profilePts, {
      segments: 24,
      axis: 'z',
      position: [3.2, 0, 0],
      material: new Material3D({
        shader: 'fresnel',
        color: PALETTE.ink,
        secondaryColor: PALETTE.accentSlate,
        showEdges: false,
      }),
    });

    vp.add3D(subCube, starMesh, vaseMesh);

    const eq = new MathTex(
      'V - E + F = 2 \\quad \\cdot \\quad \\text{Catmull-Clark} \\;\\cdot\\; \\text{extrude2D} \\;\\cdot\\; \\text{revolve2D}',
      {
        id: 'tut05_eq',
        x: 0,
        y: 370,
        fontSize: 30,
        color: PALETTE.ink,
      },
    );

    this.play(
      new FadeIn(title, { runTime: 0.45 }),
      new FadeIn(vp, { runTime: 0.65 }),
      new FadeIn(eq, { runTime: 0.55 }),
    );
    this.timeline.sfx('chime', { at: 0.25, gain: 0.22, seed: 501 });
    this.wait(3.2);
  }
}

export default defineScene(Mesh3DAndCamera3DScene, {
  id: 'manim_tut_05_3d_mesh_camera',
  fps: 60,
});
