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

test('W13-M2 Integration: CharacterRig3D spaceBlend morph, 3D IK, Mesh3D pillar RGB occlusion, pinNodeTo3D KaTeX & bit-identical dual render', { timeout: 240_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w13m2-int-'));
  const scenePath = path.join(tmpDir, 'character-rig-3d-scene.js');

  const sceneSource = `import {
  PALETTE,
  TextNode,
  MathExpr,
  Viewport3D,
  Camera3D,
  Material3D,
  Mesh3D,
  CharacterRig3D,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w13m2_character_rig_3d_integration',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 90,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0.22;
    stage.radialGlow = 0.03;

    const title = new TextNode({
      id: 'w13m2_title',
      text: 'Nhân vật 2D+3D Thống nhất trong Viewport3D',
      x: 0,
      y: -415,
      fontSize: 40,
      fontWeight: 700,
      color: PALETTE.inkPure,
    });

    const vp = new Viewport3D({
      id: 'w13m2_vp',
      x: 0,
      y: 25,
      width: 1280,
      height: 620,
      borderColor: '#27272A',
      borderWidth: 1.5,
      camera3d: new Camera3D({
        phi: Math.PI * 0.48,
        theta: -Math.PI * 0.5,
        distance: 10.0,
        scalePx: 100,
      }),
    });

    // Tall slate-blue Mesh3D pillar sitting centered at origin
    const pillar = Mesh3D.box({
      width: 0.78,
      height: 0.42,
      depth: 3.5,
      position: [0, 0, 0],
      material: new Material3D({
        shader: 'lambert',
        color: '#60A5FA',
        ambient: 0.45,
        diffuse: 0.55,
      }),
    });

    // Actor crosses from IN FRONT of pillar (frame 10, y=-1.6) to BEHIND pillar (frame 60, y=+1.6)
    // while morphing spaceBlend 0 -> 1 and reaching with 3D IK!
    const actor = new CharacterRig3D({
      id: 'w13m2_actor',
      archetype: 'classic_stick',
      spaceBlend: 0,
      position: [0, -1.6, 0],
      facing: 1,
      stroke: '#FFFFFF',
      fill: '#27272A',
      headShading: 'lambert',
      showAccentBand: true,
      accentColor: '#EAB308',
      showShadow: true,
      expression: 'focused',
      evaluateAtTime: (t) => {
        const u = Math.min(1, Math.max(0, t / 3.0));
        const spaceBlend = u;
        const isBehind = t >= 1.5;
        const yDepth = isBehind ? 1.6 : -1.6;
        const orbitYaw = (u - 0.5) * 0.45;
        const reachX = 0.75 + Math.sin(u * Math.PI * 2) * 0.25;
        return {
          spaceBlend,
          position: [0, yDepth, 0],
          rotation: [0, orbitYaw, 0],
          expression: isBehind ? 'curious' : 'focused',
          ikTargets3d: {
            handR: [reachX, yDepth - 0.15 * spaceBlend, 0.75],
          },
        };
      },
    });

    vp.add3D(pillar, actor);

    const headFormula = new MathExpr({
      id: 'w13m2_head_eq',
      latex: '\\\\vec{p}_{3D} = (x_2 s,\\\\; d s,\\\\; -y_2 s)',
      x: 0,
      y: 0,
      fontSize: 22,
      color: PALETTE.inkPure,
      meta: { allowOverlap: true },
    });
    vp.pinNodeTo3D(headFormula, (t) => actor.getSocketWorld3D('head', t), { offset: [230, -24] });

    stage.add(title, vp, headFormula);

    // Subtle deterministic camera orbit across duration
    timeline.action((p) => {
      vp.theta = -Math.PI * 0.5 + (p - 0.5) * 0.12;
    }, { target: vp, at: 0, duration: 3.0, ease: 'linear', persist: true });
  },
};
`;

  try {
    await fs.writeFile(scenePath, sceneSource, 'utf8');

    // 1. Capture frames: front of pillar (frame 10), behind pillar (frame 60), plus dual render of frame 10
    const passA = await captureSceneFrames(scenePath, { frames: [10, 60] });
    const passB = await captureSceneFrames(scenePath, { frames: [10] });
    assert.equal(passA.length, 2);
    assert.equal(passB.length, 1);

    // Bit-identical dual-render determinism check
    assert.equal(
      Buffer.compare(passA[0].buffer, passB[0].buffer),
      0,
      'Dual headless Chrome renders of CharacterRig3D frame 10 must be bit-identical',
    );

    const pngFront = parsePngBuffer(passA[0].buffer);
    const pngBack = parsePngBuffer(passA[1].buffer);

    // Pillar occupies centered band inside Viewport3D (stage center 960, vp.y=+25 -> center y=565)
    const pillarRect = { x: 880, y: 290, width: 160, height: 520 };
    const isBrightWhite = (r, g, b) => r > 220 && g > 220 && b > 220;
    const isAmber = (r, g, b) => r > 170 && g > 125 && b < 85;
    const isPillarBlue = (r, g, b) => b > 120 && b > r + 40;

    const frontWhite = countPixelsInRect(pngFront, pillarRect, isBrightWhite);
    const backWhite = countPixelsInRect(pngBack, pillarRect, isBrightWhite);
    const frontAmber = countPixelsInRect(pngFront, pillarRect, isAmber);
    const backAmber = countPixelsInRect(pngBack, pillarRect, isAmber);
    const frontBlue = countPixelsInRect(pngFront, pillarRect, isPillarBlue);
    const backBlue = countPixelsInRect(pngBack, pillarRect, isPillarBlue);

    // In front: bright white body + amber headband draw over the pillar!
    assert.ok(frontWhite > 1000, `Expected visible actor white pixels in front of pillar, got ${frontWhite} (back=${backWhite})`);
    assert.ok(frontAmber > 40, `Expected visible amber headband pixels in front of pillar, got ${frontAmber} (back=${backAmber})`);
    assert.ok(
      frontWhite > backWhite + 800,
      `Expected pillar to occlude white actor pixels when behind (front=${frontWhite}, back=${backWhite})`,
    );
    assert.ok(
      frontAmber > backAmber + 25,
      `Expected pillar to occlude amber headband when behind (front=${frontAmber}, back=${backAmber})`,
    );
    assert.ok(
      backBlue > frontBlue + 500,
      `Expected more unobstructed blue pillar pixels when actor moves behind (back=${backBlue}, front=${frontBlue})`,
    );

    // 2. Full VisualAuditor pass (0 errors)
    const audit = await runVisualAudit(scenePath, { frames: [10, 60] });
    const errors = audit.violations.filter((v) => v.severity === 'error');
    assert.deepEqual(errors, [], `CharacterRig3D VisualAuditor errors: ${JSON.stringify(errors)}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('W13-M2 Integration: inline scene object wrapper exposes CharacterRig3D exports in runVisualAudit', { timeout: 120_000 }, async () => {
  const inlineScene = {
    id: 'w13m2_inline_wrapper_smoke',
    width: 1920,
    height: 1080,
    fps: 30,
    durationInFrames: 30,
    setup({ stage }) {
      const vp = new Viewport3D({
        id: 'inline_vp',
        x: 0,
        y: 0,
        width: 960,
        height: 540,
        camera3d: new Camera3D({ distance: 9, scalePx: 95 }),
      });
      const rig = createCharacterRig3D({
        id: 'inline_actor',
        archetype: RIG_ARCHETYPE_NAMES[0],
        spaceBlend: 1,
        fill: '#27272A',
        stroke: PALETTE.inkPure,
        headShading: 'toon',
        showAccentBand: true,
        accentColor: PALETTE.accentAmber,
        expression: 'excited',
      });
      vp.add3D(rig);
      stage.add(vp);
    },
  };
  const audit = await runVisualAudit(inlineScene, { frames: [0] });
  const errors = audit.violations.filter((v) => v.severity === 'error');
  assert.deepEqual(errors, [], `inline wrapper CharacterRig3D audit errors: ${JSON.stringify(errors)}`);
});

test('W13-M2 Integration: shadow visible on Mesh3D floor slab & 0.01 wall 0.02 in front properly occludes eyes/brows/mouth', { timeout: 180_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w13m2-occ-'));
  const scenePath = path.join(tmpDir, 'character-rig-3d-occ.js');

  const sceneSource = `import {
  Viewport3D,
  Camera3D,
  Material3D,
  Mesh3D,
  CharacterRig3D,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w13m2_layerbias_occlusion',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 30,
  setup({ stage }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    // Left panel: elevated view of actor standing on a bright blue Mesh3D floor slab with contact shadow
    const vpFloor = new Viewport3D({
      id: 'vp_floor_shadow',
      x: -420,
      y: 0,
      width: 720,
      height: 620,
      camera3d: new Camera3D({ phi: Math.PI * 0.34, theta: -Math.PI * 0.42, distance: 6.2, scalePx: 145 }),
    });
    const slab = Mesh3D.box({
      width: 3.4,
      height: 3.4,
      depth: 0.12,
      position: [0, 0, -0.06], // top face at z = 0
      material: new Material3D({ shader: 'lambert', color: '#60A5FA', ambient: 0.65, diffuse: 0.35 }),
    });
    const floorRig = new CharacterRig3D({
      id: 'floor_rig',
      spaceBlend: 1,
      position: [0, 0, 1.367],
      groundZ: 0,
      showShadow: true,
      fill: '#27272A',
      stroke: '#FFFFFF',
      headShading: 'lambert',
    });
    vpFloor.add3D(slab, floorRig);

    // Right panel: thin 0.01 Mesh3D wall placed 0.02 units in front of head center + headRadiusWorld
    const vpWall = new Viewport3D({
      id: 'vp_wall_occ',
      x: 420,
      y: 0,
      width: 720,
      height: 620,
      camera3d: new Camera3D({ phi: Math.PI * 0.5, theta: 0, distance: 4.0, scalePx: 260, target: [0, 0, 1.35] }),
    });
    const wallRig = new CharacterRig3D({
      id: 'wall_rig',
      spaceBlend: 1,
      position: [0, 0, 0],
      expression: 'shocked',
      expressionColor: '#FFFFFF',
      fill: '#27272A',
      stroke: '#FFFFFF',
      headShading: 'lambert',
      showAccentBand: true,
    });
    const headPt = wallRig.solveSkeleton(0).joints.head;
    const headR = wallRig.proportions.headRadius * wallRig.proportions.headScale3D;
    const thinWall = Mesh3D.box({
      width: 0.01,
      height: 1.6,
      depth: 1.6,
      position: [headPt[0] + headR + 0.02 + 0.005, headPt[1], headPt[2]],
      material: new Material3D({ shader: 'lambert', color: '#60A5FA', ambient: 0.72, diffuse: 0.28 }),
    });
    vpWall.camera3d.target = [headPt[0], headPt[1], headPt[2]];
    vpWall.add3D(wallRig, thinWall);

    stage.add(vpFloor, vpWall);
  },
};
`;

  try {
    await fs.writeFile(scenePath, sceneSource, 'utf8');
    const frames = await captureSceneFrames(scenePath, { frames: [0] });
    const png = parsePngBuffer(frames[0].buffer);

    // Left panel floor slab around actor's feet (center around x=540, y=540..780):
    // Verify darkened blue shadow pixels sit ON TOP of the brighter blue slab.
    const floorRect = { x: 410, y: 500, width: 260, height: 170 };
    const brightBlue = countPixelsInRect(png, floorRect, (r, g, b) => b > 190 && b > r + 80);
    const shadowedBlue = countPixelsInRect(png, floorRect, (r, g, b) => b >= 90 && b <= 165 && b > r + 40);
    assert.ok(brightBlue > 5000, `expected visible blue floor slab pixels, got ${brightBlue}`);
    assert.ok(shadowedBlue > 4000, `expected darkened contact shadow pixels on top of floor slab, got ${shadowedBlue}`);

    // Right panel wall covering the head (center x=1380, y=540):
    // Eyes/brows/mouth (#FFFFFF) and amber headband MUST be completely occluded by solid blue wall!
    const wallRect = { x: 1220, y: 380, width: 320, height: 320 };
    const wallBlue = countPixelsInRect(png, wallRect, (r, g, b) => b > 120 && b > r + 40);
    const leakedWhite = countPixelsInRect(png, wallRect, (r, g, b) => r > 200 && g > 200 && b > 200);
    const leakedAmber = countPixelsInRect(png, wallRect, (r, g, b) => r > 170 && g > 125 && b < 85);
    assert.ok(wallBlue > 90000, `expected solid blue occluding wall, got ${wallBlue}`);
    assert.equal(leakedWhite, 0, `expected ZERO white eye/brow/mouth bleed-through, got ${leakedWhite}`);
    assert.equal(leakedAmber, 0, `expected ZERO amber headband bleed-through, got ${leakedAmber}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
