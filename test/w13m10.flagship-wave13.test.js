/**
 * Wave 13 Milestone 10 (`W13-M10` / `ADR-076`):
 * Pure-Node Flagship Showcase, Sidecar Validity, v1.13.0 Version Parity & Architectural Lock Suite.
 *
 * CI job: `unit-matrix` (zero Chrome/FFmpeg required).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MCP_RESOURCES,
  MCP_SERVER_INFO,
  MCP_TOOLS,
} from '../bin/fremion-mcp.js';
import { validateGraphSidecar } from '../src/studio/w12/sidecars/graph-sidecar.js';
import { validateCompositorSidecar } from '../src/studio/w12/sidecars/compositor-sidecar.js';
import * as VisualAuditorMod from '../src/qa/visual-auditor.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { Camera } from '../src/core/camera.js';
import { deriveSeed } from '../src/core/prng.js';
import { VoronoiFracture2D } from '../src/sim/cloth-soft-voronoi.js';
import * as FlagshipScene from '../scenes/wave13-alan-becker-vfx/scene.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FLAGSHIP_DIR = path.join(REPO_ROOT, 'scenes', 'wave13-alan-becker-vfx');

function stripJsComments(code) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < code.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < code.length && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

describe('W13-M10: Flagship Showcase scenes/wave13-alan-becker-vfx/', () => {
  it('ships valid brief, NFC captions, acyclic graph sidecar, Obsidian-safe compositor sidecar, and clean browser-safe scene.js', async () => {
    const [briefRaw, vttRaw, graphRaw, compRaw, sceneRaw] = await Promise.all([
      fs.readFile(path.join(FLAGSHIP_DIR, 'director-brief.json'), 'utf8'),
      fs.readFile(path.join(FLAGSHIP_DIR, 'captions.vtt'), 'utf8'),
      fs.readFile(path.join(FLAGSHIP_DIR, 'scene.graph.json'), 'utf8'),
      fs.readFile(path.join(FLAGSHIP_DIR, 'scene.compositor.json'), 'utf8'),
      fs.readFile(path.join(FLAGSHIP_DIR, 'scene.js'), 'utf8'),
    ]);

    const brief = JSON.parse(briefRaw);
    assert.equal(brief.id, 'wave13-alan-becker-vfx');
    assert.equal(brief.width, 1920);
    assert.equal(brief.height, 1080);
    assert.equal(brief.fps, 60);
    assert.ok(brief.durationSec >= 18 && brief.durationSec <= 24, `Expected 18..24s duration, got ${brief.durationSec}`);
    assert.ok(Array.isArray(brief.chapters) && brief.chapters.length === 3);
    assert.ok(Array.isArray(brief.beats) && brief.beats.length >= 6);
    assert.ok(brief.accentBudget.length <= 2);

    assert.equal(vttRaw.startsWith('WEBVTT'), true);
    for (const [label, raw] of [
      ['director-brief.json', briefRaw],
      ['captions.vtt', vttRaw],
      ['scene.graph.json', graphRaw],
      ['scene.compositor.json', compRaw],
      ['scene.js', sceneRaw],
    ]) {
      assert.equal(raw, raw.normalize('NFC'), `${label} must be strictly NFC normalized`);
    }

    // Verify director-brief.json narration matches captions.vtt cues verbatim
    const vttCues = vttRaw
      .split(/\r?\n\r?\n/)
      .slice(1)
      .map((block) => block.split(/\r?\n/).slice(1).join(' ').replace(/<[^>]+>/g, '').trim())
      .filter(Boolean);
    assert.equal(brief.beats.length, vttCues.length, 'director-brief.json beats count must match captions.vtt cues count');
    for (let i = 0; i < brief.beats.length; i++) {
      assert.equal(
        brief.beats[i].narration,
        vttCues[i],
        `director-brief.json beat ${brief.beats[i].id} narration diverges from captions.vtt cue ${i + 1}`,
      );
    }

    const graphDoc = JSON.parse(graphRaw);
    const validatedGraph = validateGraphSidecar(graphDoc);
    assert.equal(validatedGraph.schema, 'fremion.graph/v1');
    assert.equal(validatedGraph.enabled, true);
    assert.equal(validatedGraph.mountToStage, true);
    assert.ok(validatedGraph.nodes.length >= 3);
    assert.ok(validatedGraph.edges.length >= 2);

    const compDoc = JSON.parse(compRaw);
    const validatedComp = validateCompositorSidecar(compDoc);
    assert.equal(validatedComp.schema, 'fremion.compositor/v1');
    assert.equal(validatedComp.enabled, true);
    assert.ok(validatedComp.layers.length >= 1);
    assert.ok(validatedComp.grain.opacity <= 0.05, 'Obsidian grain must remain subtle');

    for (const [label, raw] of [
      ['director-brief.json', briefRaw],
      ['captions.vtt', vttRaw],
      ['scene.graph.json', graphRaw],
      ['scene.compositor.json', compRaw],
    ]) {
      assert.equal(/https?:\/\//i.test(raw), false, `${label} must not contain external URLs`);
      assert.equal(/\bGeorgia\b/i.test(raw), false, `${label} must not reference Georgia`);
    }

    assert.equal(
      stripJsComments('const u = "https://example.com"; // comment\n/* block */ const x = 1;'),
      'const u = "https://example.com"; \n const x = 1;',
    );

    const code = stripJsComments(sceneRaw);
    const bannedPatterns = [
      ['Math.random', /\bMath\.random\s*\(/],
      ['Date.now', /\bDate\.now\s*\(/],
      ['performance.now', /\bperformance\.now\s*\(/],
      ['setTimeout', /\bsetTimeout\s*\(/],
      ['setInterval', /\bsetInterval\s*\(/],
      ['requestAnimationFrame', /\brequestAnimationFrame\s*\(/],
      ['localeCompare', /\.localeCompare\s*\(/],
      ['Georgia', /\bGeorgia\b/i],
      ['external URL', /https?:\/\//i],
      ['innerHTML', /\.innerHTML\b/],
      ['inline style=', /\bstyle\s*=/],
      ['ctx.filter', /\.filter\s*=/],
      ['node:* import', /from\s+['"]node:/],
      ['studio import', /from\s+['"][^'"]*\/studio\//],
      ['render import', /from\s+['"][^'"]*\/render\//],
    ];
    for (const [label, re] of bannedPatterns) {
      assert.equal(re.test(code), false, `scenes/wave13-alan-becker-vfx/scene.js must not contain ${label}`);
    }

    // Confirm all 7 Wave 13 Pillars are genuinely wired
    for (const sym of [
      'Viewport3D',
      'Camera3D',
      'ThreeDAxes',
      'CharacterRig3D',
      'ProceduralLocomotion',
      'evaluateBehaviorAtFrame',
      'MotionStateMachine',
      'PropGripTimeline',
      'PhysicsBindingSolver',
      'ChoreographyDirector',
      'computeSpatialPan',
      'retargetPoseStreamToMotion',
      'trackPlanarQuad',
      'exportMatchMoveToCameraSidecar',
      'ProceduralGraphNode',
      'VoronoiFracture2D',
      'MathExpr',
      'MockSilentVoiceAdapter',
    ]) {
      assert.ok(code.includes(sym), `Flagship scene.js missing expected Wave 13 symbol: ${sym}`);
    }
  });

  it('maintains runtime continuity: Act 2 zero-jump handoff/bounce/spring and Act 3 sim containment + matching Voronoi seed', async () => {
    const stage = new Stage({ width: FlagshipScene.width, height: FlagshipScene.height, fps: FlagshipScene.fps });
    const camera = new Camera({ width: FlagshipScene.width, height: FlagshipScene.height });
    stage.setCamera(camera);
    const timeline = new Timeline({ fps: FlagshipScene.fps, durationInFrames: FlagshipScene.durationInFrames });
    await FlagshipScene.setup({ stage, timeline, camera, props: {} });

    const byId = (id) => {
      const stack = [stage.root, stage.hud];
      while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur) continue;
        if (cur.id === id) return cur;
        if (Array.isArray(cur.children)) stack.push(...cur.children);
        if (Array.isArray(cur.objects3d)) stack.push(...cur.objects3d);
      }
      return null;
    };

    const a1Actor = byId('a1_actor_3d');
    const a1Vp = byId('a1_vp_world');
    const actorA = byId('a2_actor_a');
    const actorB = byId('a2_actor_b');
    const orb = byId('a2_orb');
    const trail = byId('a2_orb_trail');
    const vfx = byId('a3_vfx_graph');
    assert.ok(a1Actor && a1Vp && actorA && actorB && orb && trail && vfx, 'Expected Act 1, Act 2, and Act 3 nodes on Stage');

    // Act 1: Z-axis (0, 0) must lie outside a1_pillar AABB and CharacterRig3D must keep >= 0.35 world-unit clearance across ALL 390 frames
    const pillar = a1Vp.objects3d?.find((c) => {
      if (!c || c === a1Actor || !c.vertices || c.vertices.length < 3) return false;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 2; i < c.vertices.length; i += 3) {
        minZ = Math.min(minZ, c.vertices[i]);
        maxZ = Math.max(maxZ, c.vertices[i]);
      }
      return maxZ - minZ > 1.0;
    });
    assert.ok(pillar && Array.isArray(pillar.position), 'Expected a1_pillar Mesh3D inside Viewport3D.objects3d');
    let pMinX = Infinity;
    let pMaxX = -Infinity;
    let pMinY = Infinity;
    let pMaxY = -Infinity;
    for (let i = 0; i < pillar.vertices.length; i += 3) {
      const wx = pillar.position[0] + pillar.vertices[i];
      const wy = pillar.position[1] + pillar.vertices[i + 1];
      pMinX = Math.min(pMinX, wx);
      pMaxX = Math.max(pMaxX, wx);
      pMinY = Math.min(pMinY, wy);
      pMaxY = Math.max(pMaxY, wy);
    }
    const zAxisInsidePillar = 0 >= pMinX && 0 <= pMaxX && 0 >= pMinY && 0 <= pMaxY;
    assert.equal(zAxisInsidePillar, false, `Z-axis (0,0) must not sit inside a1_pillar XY AABB [${pMinX},${pMaxX}]x[${pMinY},${pMaxY}]`);

    const distToPillarAabb = (px, py) => {
      const dx = px < pMinX ? pMinX - px : (px > pMaxX ? px - pMaxX : 0);
      const dy = py < pMinY ? pMinY - py : (py > pMaxY ? py - pMaxY : 0);
      return Math.hypot(dx, dy);
    };
    let minA1Clearance = Infinity;
    let minA1JointClearance = Infinity;
    for (let f = 0; f < 390; f++) {
      timeline.evaluateFrame(f);
      const d = distToPillarAabb(a1Actor.position[0], a1Actor.position[1]);
      if (d < minA1Clearance) minA1Clearance = d;
      const skel = a1Actor.solveSkeleton();
      const joints = skel?.joints || skel || {};
      for (const pt of Object.values(joints)) {
        if (Array.isArray(pt) && pt.length === 3 && typeof pt[0] === 'number') {
          const jd = distToPillarAabb(pt[0], pt[1]);
          if (jd < minA1JointClearance) minA1JointClearance = jd;
        }
      }
    }
    assert.ok(
      minA1Clearance >= 0.35,
      `Act 1 CharacterRig3D pillar clearance dropped to ${minA1Clearance.toFixed(3)} (< 0.35 world units)`,
    );
    assert.ok(
      minA1JointClearance >= 0.35,
      `Act 1 CharacterRig3D skeleton joint pillar clearance dropped to ${minA1JointClearance.toFixed(3)} (< 0.35 world units)`,
    );

    // Act 2 throw (f=514->515), catch (f=618->619), and release drop (f=674->675) must stay continuous
    const sampleAct2 = (f) => {
      timeline.evaluateFrame(f);
      return {
        x: orb.x,
        y: orb.y,
        tx: trail.x,
        ty: trail.y,
        ax: actorA.x,
        ay: actorA.y,
        bx: actorB.x,
        by: actorB.y,
      };
    };
    const pThrowPre = sampleAct2(514);
    const pThrowAt = sampleAct2(515);
    assert.ok(Math.hypot(pThrowAt.x - pThrowPre.x, pThrowAt.y - pThrowPre.y) < 10, `Throw jump too large: ${JSON.stringify([pThrowPre, pThrowAt])}`);
    assert.ok(Math.hypot(pThrowAt.tx - pThrowAt.x, pThrowAt.ty - pThrowAt.y) < 25, `Spring trail drifted far from orb at throw: ${JSON.stringify(pThrowAt)}`);

    const pCatchPre = sampleAct2(617);
    const pCatchAt = sampleAct2(618);
    assert.ok(Math.hypot(pCatchAt.x - pCatchPre.x, pCatchAt.y - pCatchPre.y) < 12, `Catch jump too large: ${JSON.stringify([pCatchPre, pCatchAt])}`);

    // Release drop at localF=285 (global f=675) must stay continuous and complete floor bounce before 13.18s fade-out (f=791)
    const pDropPre = sampleAct2(674);
    const pDropAt = sampleAct2(675);
    assert.ok(Math.hypot(pDropAt.x - pDropPre.x, pDropAt.y - pDropPre.y) < 10, `Drop jump too large: ${JSON.stringify([pDropPre, pDropAt])}`);

    let prevA2 = sampleAct2(390);
    let maxActorDisp = 0;
    let maxOrbY = -Infinity;
    let sawFloorBounceUp = false;
    let sawFloorContact = false;
    let prevOrbY = prevA2.y;
    for (let f = 391; f <= 809; f++) {
      const cur = sampleAct2(f);
      const dA = Math.hypot(cur.ax - prevA2.ax, cur.ay - prevA2.ay);
      const dB = Math.hypot(cur.bx - prevA2.bx, cur.by - prevA2.by);
      maxActorDisp = Math.max(maxActorDisp, dA, dB);
      if (f >= 675 && f <= 791) {
        if (cur.y > maxOrbY) maxOrbY = cur.y;
        if (cur.y >= 159.5) sawFloorContact = true;
        if (sawFloorContact && cur.y < prevOrbY) sawFloorBounceUp = true;
      }
      prevOrbY = cur.y;
      prevA2 = cur;
    }
    assert.ok(maxActorDisp < 5, `Act 2 actor displacement jumped ${maxActorDisp.toFixed(2)} px/frame (must be < 5)`);
    assert.ok(maxOrbY >= 159.5, `Act 2 orb never reached floor before fade-out (maxOrbY=${maxOrbY.toFixed(2)})`);
    assert.equal(sawFloorBounceUp, true, 'Act 2 orb must visibly bounce upward (vy < 0) after hitting floorY=160 before fade-out');

    // Verify hand-to-orb contact precision across ALL grab frames (<= 1.0 px drift with __behavior_intent included)
    let maxGrabDrift = 0;
    for (let f = 390; f <= 514; f++) {
      timeline.evaluateFrame(f);
      const handR = actorA.getSocketWorldTransform('handR');
      maxGrabDrift = Math.max(maxGrabDrift, Math.hypot(orb.x - handR.x, orb.y - handR.y));
    }
    for (let f = 618; f <= 674; f++) {
      timeline.evaluateFrame(f);
      const handL = actorB.getSocketWorldTransform('handL');
      maxGrabDrift = Math.max(maxGrabDrift, Math.hypot(orb.x - handL.x, orb.y - handL.y));
    }
    assert.ok(maxGrabDrift < 1.0, `Act 2 hand-to-orb grab drift reached ${maxGrabDrift.toFixed(3)} px (must be < 1.0 px)`);

    // Act 3: Voronoi per-node derived seed parity, >= 1 DAG edge, waving cloth, active soft-body drop/squash,
    // slate-blue fluid tint without hard box edge saturation, and zero overlap on EVERY integer frame 810..1056
    assert.equal(vfx.seed, vfx.getGraphSpec().seed, 'ProceduralGraphNode seed and embedded graph.seed must match');
    assert.ok(vfx.getGraphSpec().edges.length >= 1, 'Expected at least 1 real DAG edge inside a3_vfx_graph');
    const vNodeSpec = vfx.getGraphSpec().nodes.find((n) => n.id === 'voronoi_shatter');
    assert.ok(vNodeSpec, 'Expected voronoi_shatter node in a3_vfx_graph');
    const derivedVoronoiSim = new VoronoiFracture2D({
      ...vNodeSpec.params,
      fps: FlagshipScene.fps,
      seed: deriveSeed(vfx.seed, 'node:voronoi_shatter'),
    });
    const ev950 = vfx.evaluateAtFrame(950);
    const ref950 = derivedVoronoiSim.evaluateAtFrame(950);
    assert.ok(
      Math.hypot(
        ev950.outputs.voronoi_shatter.geometry.shards[0].cx - ref950.shards[0].cx,
        ev950.outputs.voronoi_shatter.geometry.shards[0].cy - ref950.shards[0].cy,
      ) < 0.001,
      'Voronoi graph node shards must match deriveSeed(vfx.seed, "node:voronoi_shatter")',
    );
    const halfW = vfx.width * 0.5;
    const halfH = vfx.height * 0.5;
    const clothMinByV = new Float64Array(60).fill(Infinity);
    const clothMaxByV = new Float64Array(60).fill(-Infinity);
    let softMinCy = Infinity;
    let softMaxCy = -Infinity;
    let softMaxW = 0;
    let softMinH = Infinity;
    for (let f = 810; f <= 1056; f++) {
      const ev = vfx.evaluateAtFrame(f);
      const clothPos = ev.outputs.cloth_flag.mesh.positions;
      const softPos = ev.outputs.soft_orb.mesh.positions;
      let clothMaxX = -Infinity;
      let softMinX = Infinity;
      let softMaxX = -Infinity;
      let softMinY = Infinity;
      let softMaxY = -Infinity;
      let softSumY = 0;
      for (let i = 0; i < clothPos.length; i += 2) {
        assert.ok(Math.abs(clothPos[i]) <= halfW && Math.abs(clothPos[i + 1]) <= halfH, `cloth_flag escaped bounds at f=${f}`);
        clothMaxX = Math.max(clothMaxX, clothPos[i]);
        clothMinByV[i] = Math.min(clothMinByV[i], clothPos[i]);
        clothMaxByV[i] = Math.max(clothMaxByV[i], clothPos[i]);
      }
      for (let i = 0; i < softPos.length; i += 2) {
        assert.ok(Math.abs(softPos[i]) <= halfW && Math.abs(softPos[i + 1]) <= halfH, `soft_orb escaped bounds at f=${f}: (${softPos[i]}, ${softPos[i + 1]})`);
        softMinX = Math.min(softMinX, softPos[i]);
        softMaxX = Math.max(softMaxX, softPos[i]);
        softMinY = Math.min(softMinY, softPos[i + 1]);
        softMaxY = Math.max(softMaxY, softPos[i + 1]);
        softSumY += softPos[i + 1];
      }
      const softCy = softSumY / (softPos.length / 2);
      softMinCy = Math.min(softMinCy, softCy);
      softMaxCy = Math.max(softMaxCy, softCy);
      softMaxW = Math.max(softMaxW, softMaxX - softMinX);
      softMinH = Math.min(softMinH, softMaxY - softMinY);
      let vorMinX = Infinity;
      let vorMaxX = -Infinity;
      for (const shard of ev.outputs.voronoi_shatter.geometry.shards) {
        for (const v of shard.worldVertices) {
          assert.ok(Math.abs(v.x) <= halfW && Math.abs(v.y) <= halfH, `voronoi_shatter escaped bounds at f=${f}: (${v.x}, ${v.y})`);
          vorMinX = Math.min(vorMinX, v.x);
          vorMaxX = Math.max(vorMaxX, v.x);
        }
      }
      assert.ok(clothMaxX < vorMinX, `cloth_flag (${clothMaxX.toFixed(1)}) overlapped voronoi_shatter (${vorMinX.toFixed(1)}) at f=${f}`);
      assert.ok(vorMaxX < softMinX, `voronoi_shatter (${vorMaxX.toFixed(1)}) overlapped soft_orb (${softMinX.toFixed(1)}) at f=${f}`);
    }
    let clothMaxVertDx = 0;
    for (let i = 0; i < 60; i += 2) {
      clothMaxVertDx = Math.max(clothMaxVertDx, clothMaxByV[i] - clothMinByV[i]);
    }
    assert.ok(clothMaxVertDx >= 18, `cloth_flag waving sway too weak (${clothMaxVertDx.toFixed(1)} px < 18 px)`);
    assert.ok(softMaxCy - softMinCy >= 80, `soft_orb did not drop/bounce visibly in Act 3A (cy range ${(softMaxCy - softMinCy).toFixed(1)} px)`);
    assert.ok(softMaxW / softMinH >= 1.35, `soft_orb did not visibly squash on impact (maxW/minH=${(softMaxW / softMinH).toFixed(2)})`);

    // Fluid tint & zero hard box-edge saturation at mid-act (f=920)
    const fluid920 = vfx.evaluateAtFrame(920).outputs.fluid_bg.field;
    let fEdgeMaxA = 0;
    let fSumR = 0;
    let fSumB = 0;
    let fCnt = 0;
    for (let y = 0; y < fluid920.height; y++) {
      for (let x = 0; x < fluid920.width; x++) {
        const idx = (y * fluid920.width + x) * 4;
        const a = fluid920.rgba[idx + 3];
        if (x === 0 || x === fluid920.width - 1 || y === 0 || y === fluid920.height - 1) {
          fEdgeMaxA = Math.max(fEdgeMaxA, a);
        }
        if (a > 20) {
          fSumR += fluid920.rgba[idx];
          fSumB += fluid920.rgba[idx + 2];
          fCnt += 1;
        }
      }
    }
    assert.ok(fCnt > 20, `fluid_bg had too few active tinted pixels at f=920 (${fCnt})`);
    assert.ok((fSumB / fCnt) - (fSumR / fCnt) >= 20, `fluid_bg lacked #60A5FA slate-blue tint (avgB-avgR=${((fSumB - fSumR) / fCnt).toFixed(1)})`);
    assert.ok(fEdgeMaxA <= 25, `fluid_bg saturated box edge at f=920 (edgeMaxA=${fEdgeMaxA})`);
  });
});

describe('W13-M10: v1.13.0 Version Parity & Constitutional Locks', () => {
  it('enforces v1.13.0 across package.json, package-lock.json, FremionStudioLauncher.cs, and fremion-mcp.js', async () => {
    const [pkgRaw, lockRaw, csRaw] = await Promise.all([
      fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'),
      fs.readFile(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'),
      fs.readFile(path.join(REPO_ROOT, 'desktop', 'FremionStudioLauncher.cs'), 'utf8'),
    ]);
    const pkg = JSON.parse(pkgRaw);
    const lock = JSON.parse(lockRaw);
    assert.equal(pkg.version, '1.13.0');
    assert.equal(lock.version, '1.13.0');
    assert.equal(lock.packages?.['']?.version, '1.13.0');
    assert.match(csRaw, /private const string AppVersion = "1\.13\.0";/);
    assert.equal(MCP_SERVER_INFO.version, '1.13.0');
    assert.equal(MCP_RESOURCES.length, 10);
    assert.equal(MCP_TOOLS.length, 46);
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://compositor'));
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://graph'));
  });

  it('preserves 101-module src/index.js barrel, acyclic procedural-graph.js, and 15-export visual-auditor.js', async () => {
    const indexEntry = path.join(REPO_ROOT, 'src', 'index.js');
    const indexSrc = await fs.readFile(indexEntry, 'utf8');
    const reExports = [...indexSrc.matchAll(/^export\s+\*\s+from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.equal(reExports.length, 101, `Expected 101 re-exported modules in src/index.js, got ${reExports.length}`);

    const visited = new Set();
    const queue = [indexEntry];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (visited.has(cur)) continue;
      visited.add(cur);
      const raw = stripJsComments(await fs.readFile(cur, 'utf8'));
      for (const m of raw.matchAll(/^\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
        const spec = m[1];
        assert.equal(spec.startsWith('node:') || isBuiltin(spec), false, `Forbidden Node import ${spec} in ${cur}`);
        assert.equal(/(?:^|\/)(?:render|studio)(?:\/|$)/.test(spec), false, `Forbidden render/studio import ${spec} in ${cur}`);
        const target = spec.startsWith('/src/')
          ? path.resolve(REPO_ROOT, spec.slice(1))
          : path.resolve(path.dirname(cur), spec);
        queue.push(target);
      }
    }
    assert.ok(visited.size >= 102, `Expected visited.size >= 102, got ${visited.size}`);

    const pgSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'core', 'procedural-graph.js'), 'utf8');
    const pgStaticImports = [...pgSrc.matchAll(/^\s*import\s+[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.deepEqual(pgStaticImports, ['./prng.js']);

    assert.equal(Object.keys(VisualAuditorMod).length, 15);
    const vaSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js'), 'utf8');
    const vaStaticImports = [...vaSrc.matchAll(/^\s*import\s+[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const spec of vaStaticImports) {
      assert.equal(/(?:studio|render)/.test(spec), false, `visual-auditor.js must not statically import "${spec}"`);
    }
  });
});
