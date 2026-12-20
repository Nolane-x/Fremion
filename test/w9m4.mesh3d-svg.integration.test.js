import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { captureSceneFrames } from '../src/render/headless-renderer.js';
import { parsePngBuffer, runVisualAudit } from '../src/qa/visual-auditor.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

function countPixelsInRect(parsedPng, rect, predicate) {
  const { width, height, rgbaBuffer } = parsedPng;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      if (predicate(rgbaBuffer[idx], rgbaBuffer[idx + 1], rgbaBuffer[idx + 2])) {
        count++;
      }
    }
  }
  return count;
}

function computeRectMae(pngA, pngB, rect) {
  const { width, rgbaBuffer: a } = pngA;
  const { rgbaBuffer: b } = pngB;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(pngA.height, Math.ceil(rect.y + rect.height));
  let sum = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      sum += Math.abs(a[idx] - b[idx]) + Math.abs(a[idx + 1] - b[idx + 1]) + Math.abs(a[idx + 2] - b[idx + 2]);
      total += 3;
    }
  }
  return total > 0 ? sum / total : 0;
}

test('W9-M4 Integration: Real Headless Chrome rendering & VisualAuditor QA for Mesh3D shaders/subdivision/extrude/revolve & SvgMobject animations', { timeout: 240_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m4-int-'));
  const meshScenePath = path.join(tmpDir, 'mesh3d-scene.js');
  const svgScenePath = path.join(tmpDir, 'svg-mobject-scene.js');

  const meshSceneSource = `import {
  PALETTE,
  TextNode,
  MathExpr,
  Viewport3D,
  Camera3D,
  Material3D,
  Mesh3D,
  extrude2D,
  revolve2D,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m4_mesh3d_integration',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 30,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0.28;
    stage.radialGlow = 0.04;

    const title = new TextNode({
      id: 'mesh_title',
      text: 'Động cơ Lưới 3D Thuần Canvas2D',
      x: 0,
      y: -410,
      fontSize: 42,
      fontWeight: 700,
      color: PALETTE.inkPure,
    });

    const formula = new MathExpr({
      id: 'mesh_euler_eq',
      latex: 'V - E + F = 2 \\\\quad (\\\\text{Catmull-Clark \\\\& Loop})',
      x: 0,
      y: 385,
      fontSize: 34,
      color: PALETTE.ink,
    });

    const vp = new Viewport3D({
      id: 'mesh_viewport',
      x: 0,
      y: -15,
      width: 1360,
      height: 620,
      borderColor: '#27272A',
      borderWidth: 1.5,
      camera3d: new Camera3D({
        phi: 1.12,
        theta: -0.68,
        distance: 9.8,
        scalePx: 115,
        ambientRotationRate: 0.45,
      }),
    });

    // 1. Catmull-Clark subdivided cube with Phong + Checker procedural texture
    const subCube = Mesh3D.box({ width: 1.9, height: 1.9, depth: 1.9, segments: 1 })
      .subdivide({ scheme: 'catmull-clark', levels: 2 });
    subCube.position = [-3.4, 0, 0.2];
    subCube.material = new Material3D({
      shader: 'phong',
      color: '#60A5FA',
      secondaryColor: '#27272A',
      texture: 'checker',
      textureScale: 8,
      specular: 0.55,
      shininess: 32,
    });

    // 2. Extruded concave 5-point star with bevel & Toon cel shading
    const starPts = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 130 : 56;
      const a = (i / 10) * Math.PI * 2 - Math.PI * 0.5;
      starPts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    const starMesh = extrude2D(starPts, {
      depth: 0.55,
      bevel: 0.1,
      bevelSegments: 2,
      scale: 0.01,
      position: [-1.1, 0, 0.1],
      rotation: [0.45, 0.3, 0],
      material: new Material3D({
        shader: 'toon',
        color: '#EAB308',
        toonBands: 4,
        showEdges: true,
        edgeColor: '#27272A',
        edgeWidth: 0.8,
      }),
    });

    // 3. Revolved goblet with Fresnel rim glow
    const vaseProfile = [
      [0, -1.15],
      [0.68, -1.15],
      [0.2, -0.78],
      [0.16, -0.15],
      [0.82, 0.55],
      [0.72, 1.15],
      [0, 1.15],
    ];
    const vaseMesh = revolve2D(vaseProfile, {
      segments: 28,
      axis: 'z',
      position: [1.35, 0, 0.0],
      material: new Material3D({
        shader: 'fresnel',
        color: '#27272A',
        fresnelColor: '#60A5FA',
        fresnelPower: 2.2,
      }),
    });

    // 4. Wireframe torus with monochrome ink
    const wireTorus = Mesh3D.torus({
      radius: 0.95,
      tube: 0.34,
      radialSegments: 14,
      tubularSegments: 24,
      position: [3.65, 0, 0.15],
      rotation: [0.65, 0.25, 0],
      material: new Material3D({
        shader: 'wireframe',
        wireframeColor: '#F5F5F7',
        wireframeWidth: 1.2,
      }),
    });

    vp.add3D(subCube, starMesh, vaseMesh, wireTorus);
    stage.add(title, vp, formula);
    timeline.action((eased) => {
      starMesh.rotation = [0.45, 0.3 + eased * 1.2, 0];
    }, { target: vp, at: 0, duration: 1.0, ease: 'linear', persist: true });
  },
};
`;

  const svgSceneSource = `import {
  PALETTE,
  TextNode,
  SvgMobject,
  Write,
  Create,
  LaggedStartMap,
} from ${JSON.stringify(INDEX_URL)};

const SVG_ARTWORK = \`
<svg viewBox="0 0 320 240" width="320" height="240">
  <defs>
    <linearGradient id="amberGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#EAB308"/>
      <stop offset="100%" stop-color="#F5F5F7"/>
    </linearGradient>
    <radialGradient id="slateCore" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#60A5FA" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#101014" stop-opacity="0.95"/>
    </radialGradient>
    <circle id="node_badge" cx="0" cy="0" r="10"/>
  </defs>
  <g transform="translate(160, 120)">
    <rect id="frame_box" x="-130" y="-92" width="260" height="184" rx="20" fill="url(#slateCore)" stroke="#A1A1AA" stroke-width="2.5"/>
    <circle id="main_ring" cx="0" cy="0" r="64" fill="none" stroke="url(#amberGrad)" stroke-width="4.5"/>
    <ellipse id="orbit_a" cx="0" cy="0" rx="92" ry="30" fill="none" stroke="#60A5FA" stroke-width="2.2" transform="rotate(28)"/>
    <ellipse id="orbit_b" cx="0" cy="0" rx="92" ry="30" fill="none" stroke="#60A5FA" stroke-width="2.2" transform="rotate(-28)"/>
    <polygon id="core_diamond" points="0,-32 26,0 0,32 -26,0" fill="#EAB308" stroke="#F5F5F7" stroke-width="2"/>
    <line id="cross_h" x1="-108" y1="0" x2="108" y2="0" style="stroke: #F5F5F7; stroke-width: 1.6; stroke-dasharray: 6 5"/>
    <polyline id="signal_wave" points="-96,68 -64,54 -32,68 0,54 32,68 64,54 96,68" fill="none" stroke="#F5F5F7" stroke-width="2.4"/>
    <use id="sat_l" href="#node_badge" x="-88" y="-36" fill="#EAB308" stroke="#F5F5F7" stroke-width="2"/>
    <use id="sat_r" href="#node_badge" x="88" y="36" fill="#60A5FA" stroke="#F5F5F7" stroke-width="2"/>
  </g>
</svg>
\`;

export default {
  id: 'w9m4_svg_mobject_integration',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 45,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0.25;
    stage.radialGlow = 0.04;

    const title = new TextNode({
      id: 'svg_title',
      text: 'SvgMobject: Đồ họa Vector & Hoạt hình Từng Đường',
      x: 0,
      y: -380,
      fontSize: 40,
      fontWeight: 700,
      color: PALETTE.inkPure,
    });

    const leftSvg = new SvgMobject(SVG_ARTWORK, {
      id: 'svg_left',
      fitWidth: 520,
      fitHeight: 390,
      x: -360,
      y: 30,
    });

    const rightSvg = leftSvg.copy({ id: 'svg_right' });
    rightSvg.x = 360;
    rightSvg.y = 30;

    stage.add(title, leftSvg, rightSvg);

    const wAnim = new Write(leftSvg, { runTime: 1.0, lagRatio: 0.1 });
    wAnim.schedule(timeline, 0);

    const lagAnim = new LaggedStartMap(Create, rightSvg, { runTime: 1.0, lagRatio: 0.12 });
    lagAnim.schedule(timeline, 0.15);

    const highlightAnim = rightSvg.getPath('core_diamond').animate.scale(1.25);
    highlightAnim.schedule(timeline, 1.15);
  },
};
`;

  try {
    await fs.writeFile(meshScenePath, meshSceneSource, 'utf8');
    await fs.writeFile(svgScenePath, svgSceneSource, 'utf8');

    // 1. Capture Mesh3D frames & verify non-blank distinct shaded/animated pixels + VisualAuditor 0 errors
    const meshCaptured = await captureSceneFrames(meshScenePath, { frames: [0, 15] });
    assert.equal(meshCaptured.length, 2);
    const meshPng0 = parsePngBuffer(meshCaptured[0].buffer);
    const meshPng15 = parsePngBuffer(meshCaptured[1].buffer);

    const amberPixels = countPixelsInRect(
      meshPng15,
      { x: 280, y: 200, width: 1360, height: 620 },
      (r, g, b) => r > 150 && g > 110 && b < 80,
    );
    const bluePixels = countPixelsInRect(
      meshPng15,
      { x: 280, y: 200, width: 1360, height: 620 },
      (r, g, b) => b > 140 && b > r + 40,
    );
    const brightWirePixels = countPixelsInRect(
      meshPng15,
      { x: 1180, y: 250, width: 420, height: 500 },
      (r, g, b) => r > 190 && g > 190 && b > 190,
    );
    assert.ok(amberPixels > 400, `Expected visible amber toon star pixels, got ${amberPixels}`);
    assert.ok(bluePixels > 800, `Expected visible slate-blue phong/fresnel mesh pixels, got ${bluePixels}`);
    assert.ok(brightWirePixels > 150, `Expected visible wireframe torus pixels, got ${brightWirePixels}`);

    const meshMae = computeRectMae(meshPng0, meshPng15, { x: 280, y: 200, width: 1360, height: 620 });
    assert.ok(meshMae > 1.0, `Expected animated Mesh3D frames 0 vs 15 to differ visually (MAE=${meshMae.toFixed(2)})`);

    const meshAudit = await runVisualAudit(meshScenePath, { frames: [0, 15] });
    const meshErrors = meshAudit.violations.filter((v) => v.severity === 'error');
    assert.deepEqual(meshErrors, [], `Mesh3D scene VisualAuditor errors: ${JSON.stringify(meshErrors)}`);

    // 2. Capture SvgMobject frames & verify progressive Write/Create animation + VisualAuditor 0 errors
    const svgCaptured = await captureSceneFrames(svgScenePath, { frames: [4, 24, 42] });
    assert.equal(svgCaptured.length, 3);
    const svgPngEarly = parsePngBuffer(svgCaptured[0].buffer);
    const svgPngMid = parsePngBuffer(svgCaptured[1].buffer);
    const svgPngEnd = parsePngBuffer(svgCaptured[2].buffer);

    const svgAmberEnd = countPixelsInRect(
      svgPngEnd,
      { x: 300, y: 300, width: 1320, height: 560 },
      (r, g, b) => r > 170 && g > 125 && b < 90,
    );
    const svgBlueEnd = countPixelsInRect(
      svgPngEnd,
      { x: 300, y: 300, width: 1320, height: 560 },
      (r, g, b) => b > 130 && b > r + 30,
    );
    assert.ok(svgAmberEnd > 800, `Expected visible amber SVG gradient/fill pixels, got ${svgAmberEnd}`);
    assert.ok(svgBlueEnd > 1000, `Expected visible slate-blue SVG gradient/stroke pixels, got ${svgBlueEnd}`);

    const maeEarlyEnd = computeRectMae(svgPngEarly, svgPngEnd, { x: 300, y: 300, width: 1320, height: 560 });
    const maeMidEnd = computeRectMae(svgPngMid, svgPngEnd, { x: 300, y: 300, width: 1320, height: 560 });
    assert.ok(maeEarlyEnd > 2.0, `Expected SvgMobject early vs end animation difference (MAE=${maeEarlyEnd.toFixed(2)})`);
    assert.ok(maeMidEnd > 0.25, `Expected SvgMobject mid vs end animation difference (MAE=${maeMidEnd.toFixed(2)})`);

    const svgAudit = await runVisualAudit(svgScenePath, { frames: [15, 42] });
    const svgErrors = svgAudit.violations.filter((v) => v.severity === 'error');
    assert.deepEqual(svgErrors, [], `SvgMobject scene VisualAuditor errors: ${JSON.stringify(svgErrors)}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('W9-M4 Integration [HIGH-7]: Live Headless Chrome CDP pixel verification of rotated objectBoundingBox gradient (TOP=red, BOTTOM=blue)', { timeout: 120_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m4-rotgrad-'));
  const scenePath = path.join(tmpDir, 'rotated-obb-grad-scene.js');

  const sceneSource = `import { SvgMobject } from ${JSON.stringify(INDEX_URL)};

const ROTATED_GRAD_SVG = \`
<svg viewBox="0 0 100 100" width="100" height="100">
  <defs>
    <linearGradient id="redToBlue" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#ff0000"/>
      <stop offset="100%" stop-color="#0000ff"/>
    </linearGradient>
  </defs>
  <rect id="rotRect" x="0" y="0" width="100" height="100" fill="url(#redToBlue)" transform="rotate(90, 50, 50)"/>
</svg>
\`;

export default {
  id: 'w9m4_high7_rotated_obb_gradient',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 1,
  setup({ stage }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    const mob = new SvgMobject(ROTATED_GRAD_SVG, {
      id: 'rot_grad_mob',
      fitWidth: 600,
      fitHeight: 600,
      x: 0,
      y: 0,
    });
    stage.add(mob);
  },
};
`;

  try {
    await fs.writeFile(scenePath, sceneSource, 'utf8');
    const captured = await captureSceneFrames(scenePath, { frames: [0] });
    assert.equal(captured.length, 1);
    const png = parsePngBuffer(captured[0].buffer);

    // Stage center is (960, 540), fitted 600x600 rect spans x in [660..1260], y in [240..840]
    const samplePixel = (x, y) => {
      const idx = (y * png.width + x) * 4;
      return {
        r: png.rgbaBuffer[idx],
        g: png.rgbaBuffer[idx + 1],
        b: png.rgbaBuffer[idx + 2],
      };
    };

    const topPx = samplePixel(960, 270); // near top edge
    const bottomPx = samplePixel(960, 810); // near bottom edge
    const leftMidPx = samplePixel(700, 540); // middle-left (should be purple ~128,0,128)
    const rightMidPx = samplePixel(1220, 540); // middle-right (should match middle-left!)

    assert.ok(
      topPx.r > 200 && topPx.b < 60,
      `[HIGH-7] Rotated OBB gradient TOP pixel must be RED, got rgb(${topPx.r}, ${topPx.g}, ${topPx.b})`,
    );
    assert.ok(
      bottomPx.b > 200 && bottomPx.r < 60,
      `[HIGH-7] Rotated OBB gradient BOTTOM pixel must be BLUE, got rgb(${bottomPx.r}, ${bottomPx.g}, ${bottomPx.b})`,
    );
    assert.ok(
      Math.abs(leftMidPx.r - rightMidPx.r) < 10 && Math.abs(leftMidPx.b - rightMidPx.b) < 10,
      `[HIGH-7] Rotated OBB gradient horizontal midline must be uniform purple, got left=(${leftMidPx.r},${leftMidPx.g},${leftMidPx.b}) right=(${rightMidPx.r},${rightMidPx.g},${rightMidPx.b})`,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
