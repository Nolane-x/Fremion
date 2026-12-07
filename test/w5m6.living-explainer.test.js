/**
 * W5-M6 Integration & Determinism Suite
 * Validates «Từ Dao Động Đến Trí Tuệ» (90.0s / 5,400 frames @ 1920x1080, 60fps).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  Composition,
  parseVtt,
  validateDirectorBrief,
  scoreRetentionPacing,
  auditSimulations,
  auditAssets,
  auditAudioMix,
  OfflineMixer,
  runVisualAudit,
} from '../src/index.js';
import {
  resolveSidecarPath,
  validateLayoutSidecar,
  validateTimingsSidecar,
} from '../src/studio/server.js';
import { computeSceneCacheKey } from '../src/render/headless-renderer.js';
import * as sceneMod from '../scenes/wave5-living-explainer/scene.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCENE_DIR = path.join(REPO_ROOT, 'scenes', 'wave5-living-explainer');
const SCENE_PATH = path.join(SCENE_DIR, 'scene.js');
const BANNED_SERIF = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);

function findNodesById(root) {
  const map = new Map();
  const walk = (n) => {
    if (!n) return;
    if (n.id) map.set(n.id, n);
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(root);
  return map;
}

test('W5-M6 browser purity, NFC Vietnamese, privacy hygiene, and synchronized VTT', async () => {
  const sceneSrc = await fs.readFile(SCENE_PATH, 'utf8');
  const briefRaw = await fs.readFile(path.join(SCENE_DIR, 'director-brief.json'), 'utf8');
  const vttRaw = await fs.readFile(path.join(SCENE_DIR, 'captions.vtt'), 'utf8');
  const layoutRaw = await fs.readFile(path.join(SCENE_DIR, 'scene.layout.json'), 'utf8');
  const timingsRaw = await fs.readFile(path.join(SCENE_DIR, 'scene.timings.json'), 'utf8');

  // Pure browser-safe top-level imports in scene.js
  assert.equal(/^\s*import\s+[^;]*['"]node:/m.test(sceneSrc), false, 'scene.js must not have static node:* imports');
  assert.equal(/^\s*import\s+[^;]*['"]\.\.\/\.\.\/src\/(?:render|studio)\//m.test(sceneSrc), false, 'scene.js must not import render/* or studio/*');
  assert.equal(/Math\.random\s*\(|Date\.now\s*\(|_nextId/.test(sceneSrc), false, 'scene.js must be deterministic');
  assert.equal(/https?:\/\//i.test(sceneSrc), false, 'scene.js must not embed remote URLs');

  for (const [label, content] of [
    ['scene.js', sceneSrc],
    ['director-brief.json', briefRaw],
    ['captions.vtt', vttRaw],
    ['scene.layout.json', layoutRaw],
    ['scene.timings.json', timingsRaw],
  ]) {
    assert.equal(content.includes(BANNED_SERIF), false, `${label} must not reference banned legacy serif`);
    assert.equal(/(?:C:\\Users\\|\/Users\/)/i.test(content), false, `${label} must not embed personal paths`);
    assert.equal(content, content.normalize('NFC'), `${label} must be strictly NFC normalized`);
  }

  assert.equal(sceneMod.INLINE_VTT.replace(/\r\n/g, '\n'), vttRaw.replace(/\r\n/g, '\n'));
  const cues = parseVtt(sceneMod.INLINE_VTT);
  assert.equal(cues.length, 30);
  assert.equal(cues[0].start, 0);
  assert.equal(cues[cues.length - 1].end, 90);
});

test('W5-M6 director-brief.json and sidecars satisfy schema & pacing gates (>= 85)', async () => {
  const brief = JSON.parse(await fs.readFile(path.join(SCENE_DIR, 'director-brief.json'), 'utf8'));
  const validated = validateDirectorBrief(brief);
  assert.equal(validated.durationSec, 90);
  assert.equal(validated.beats.length, 30);
  assert.equal(validated.chapters.length, 6);

  const pacing = scoreRetentionPacing(brief);
  assert.ok(pacing.score >= 85, `Expected pacing >= 85, got ${pacing.score}`);
  assert.ok(pacing.metrics.beatDurationCv >= 0.12, `Expected CV >= 0.12, got ${pacing.metrics.beatDurationCv}`);
  assert.ok(pacing.metrics.maxStaticHoldSec <= 3.6, `Expected maxStaticHoldSec <= 3.6, got ${pacing.metrics.maxStaticHoldSec}`);

  assert.equal(path.resolve(resolveSidecarPath(SCENE_PATH, 'layout')), path.join(SCENE_DIR, 'scene.layout.json'));
  assert.equal(path.resolve(resolveSidecarPath(SCENE_PATH, 'timings')), path.join(SCENE_DIR, 'scene.timings.json'));

  const layoutSidecar = validateLayoutSidecar(JSON.parse(await fs.readFile(path.join(SCENE_DIR, 'scene.layout.json'), 'utf8')));
  const timingsSidecar = validateTimingsSidecar(JSON.parse(await fs.readFile(path.join(SCENE_DIR, 'scene.timings.json'), 'utf8')));
  assert.equal(layoutSidecar.version, 1);
  assert.equal(Object.keys(layoutSidecar.waypoints).length, 7);
  assert.equal(timingsSidecar.beats.length, 30);

  const key = await computeSceneCacheKey(
    {
      scenePath: SCENE_PATH,
      sceneDir: SCENE_DIR,
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 5400,
    },
    { proxy: 1 },
    {},
  );
  assert.ok(typeof key === 'string' && key.length >= 16);
});

test('W5-M6 Composition.fromScene, SimTrace hash determinism, and mountLocalSim offsets', async (t) => {
  const tmpVo = await fs.mkdtemp(path.join(os.tmpdir(), 'w5m6-test-vo-'));
  t.after(async () => {
    await fs.rm(tmpVo, { recursive: true, force: true });
  });

  const comp1 = await Composition.fromScene(sceneMod);
  assert.equal(comp1.id, 'wave5-living-explainer');
  assert.equal(comp1.width, 1920);
  assert.equal(comp1.height, 1080);
  assert.equal(comp1.fps, 60);
  assert.equal(comp1.durationInFrames, 5400);

  const ctx1 = await comp1.setup({ voiceoverDir: tmpVo });
  const comp2 = await Composition.fromScene(sceneMod);
  const ctx2 = await comp2.setup({ voiceoverDir: tmpVo });

  const nodes1 = findNodesById(ctx1.stage.root);
  const nodes2 = findNodesById(ctx2.stage.root);

  // Verify SimTrace computeHash() parity directly after setup (no hidden lazy bake!)
  for (const simId of ['a1_physics', 'a1_scarf', 'a4_agents', 'a5_astar', 'a5_nn']) {
    const n1 = nodes1.get(simId);
    const n2 = nodes2.get(simId);
    assert.ok(n1 && n2, `Missing simulation node ${simId}`);
    assert.ok(n1.trace && n2.trace, `Expected ${simId}.trace to be baked during setup()`);
    assert.equal(n1.trace.computeHash(), n2.trace.computeHash(), `SimTrace hash mismatch for ${simId}`);
  }
  const scarfNode = nodes1.get('a1_scarf');
  assert.notDeepEqual(
    Array.from(scarfNode.trace.sampleAtFrame(180).values),
    Array.from(scarfNode.trace.sampleAtFrame(0).values),
    'a1_scarf must follow a1_rig motion rather than remaining static',
  );

  // Verify mountLocalSim offsets in Act IV (52.0s => frame 3120) and Act V (60.0s => frame 3600)
  const agents = nodes1.get('a4_agents');
  assert.deepEqual(agents.getAuditSubBounds(3120), agents.getAuditSubBounds(0));
  assert.notDeepEqual(agents.getAuditSubBounds(3360), agents.getAuditSubBounds(3120));

  const astar = nodes1.get('a5_astar');
  assert.deepEqual(astar.getAuditSubBounds(3600), astar.getAuditSubBounds(0));
  assert.notDeepEqual(astar.trace.sampleAtFrame(450), astar.trace.sampleAtFrame(0));
  let capturedLocalT = null;
  const fakeSim = {
    draw(_ctx, t) {
      capturedLocalT = t;
    },
  };
  sceneMod.mountLocalSim(fakeSim, 60.0, 60);
  fakeSim.draw(null, 67.5, ctx1.stage);
  assert.equal(capturedLocalT, 7.5);

  // Verify 6-zone SpatialWorld + 7-waypoint CameraJourney + HUD real config
  assert.equal(ctx1.stage.meta.fremionSpatialWorld.zones.length, 6);
  assert.equal(ctx1.stage.meta.fremionSpatialWorld.waypoints.length, 7);
  const hudNodes = findNodesById(ctx1.stage.hud);
  const hudRuler = hudNodes.get('hud_timeline_ruler');
  const hudSubs = hudNodes.get('hud_subtitles');
  assert.ok(hudRuler && hudSubs && hudNodes.has('hud_watermark'));
  assert.equal(hudRuler.duration, 90);
  assert.equal(hudSubs.hasTimelineRuler, true);
  assert.equal(hudSubs.maxWidth, 1080);

  // Verify Wave 5 rig/ribbon/mpm/particles/impact contract fidelity (no silently ignored opts)
  const rigNode = nodes1.get('a1_rig');
  assert.equal(rigNode.stroke, '#F5F5F7');
  assert.equal(rigNode.showAccentBand, true);
  assert.equal(rigNode.accentColor, '#60A5FA');
  assert.ok(Object.keys(rigNode.poseLayers[1].pose).includes('shoulderR'));

  const mpmNode = nodes1.get('a4_mpm');
  assert.ok(mpmNode.parallaxStrength < 1);
  assert.equal(mpmNode.showBorder, true);

  const particlesNode = nodes1.get('a6_particles');
  assert.equal(particlesNode.mode, 'sparks');
  assert.equal(particlesNode.burstAt, 80.5);
  assert.ok(particlesNode.width <= 1080);

  const impactSfxAt805 = (ctx1.timeline.sfxEvents ?? []).filter(
    (ev) => Math.abs((ev.time ?? 0) - 80.5) < 0.05 && ev.preset === 'impact',
  );
  assert.equal(impactSfxAt805.length, 1);

  // Seek invariance on full scene evaluation (0 -> 2100 -> 100 -> 2100 -> 2700 -> 4830 -> 5399 -> 2700)
  const a3Mol = nodes1.get('a3_mol');
  comp1.evaluate(0, ctx1);
  comp1.evaluate(2100, ctx1);
  const arrowsAt2100 = a3Mol.electronArrows.map((a) => a.drawProgress);
  assert.ok(arrowsAt2100.every((p) => p > 0.7), `Expected Act III electronArrows active at f=2100, got ${arrowsAt2100}`);
  comp1.evaluate(100, ctx1);
  assert.deepEqual(a3Mol.electronArrows.map((a) => a.drawProgress), [0, 0, 0]);
  comp1.evaluate(2100, ctx1);
  assert.deepEqual(a3Mol.electronArrows.map((a) => a.drawProgress), arrowsAt2100);
  comp1.evaluate(2700, ctx1);
  const midAgents = JSON.stringify(agents.getAuditSubBounds(3360));
  comp1.evaluate(4830, ctx1);
  assert.equal(Math.round(ctx1.camera.x), -2600);
  comp1.evaluate(5399, ctx1);
  assert.ok(Math.abs(ctx1.camera.zoom - 0.225) < 0.02);
  comp1.evaluate(2700, ctx1);
  assert.equal(JSON.stringify(agents.getAuditSubBounds(3360)), midAgents);

  // Programmatic Sim, Asset, Audio auditors pass with 0 errors
  const simAudit = await auditSimulations(ctx1.stage, ctx1.timeline);
  assert.equal(simAudit.errors.length, 0, JSON.stringify(simAudit.errors));

  const assetAudit = await auditAssets({
    stage: ctx1.stage,
    timeline: ctx1.timeline,
    rootDir: REPO_ROOT,
    sceneDir: SCENE_DIR,
  });
  const assetErrors = assetAudit.errors ?? [];
  assert.equal(assetErrors.length, 0, JSON.stringify(assetErrors));

  const mixer = new OfflineMixer({ sampleRate: 48000, mastering: true });
  const mixed = await mixer.mix(ctx1.timeline, { durationSec: 90 });
  const audioAudit = auditAudioMix(mixed, ctx1.timeline.toAudioEventGraph());
  const audioErrors = audioAudit.errors ?? [];
  assert.equal(audioErrors.length, 0, JSON.stringify(audioErrors));
});

test('W5-M6 remediations: ../../assets ArchivalMedia, RenderGate wiring, kickerColor, zero VO truncation, no tmpdir leak, and Timeline Map pacing', async () => {
  const voTmpDir = path.join(os.tmpdir(), 'wave5-living-explainer-vo');
  await fs.rm(voTmpDir, { recursive: true, force: true });

  const comp = await Composition.fromScene(sceneMod);
  const ctx = await comp.setup(); // No voiceoverDir -> inMemoryOnly mode
  const nodes = findNodesById(ctx.stage.root);

  // 1. ../../assets/archival/* resolves in Node with _ready === true & _loadError === null
  const archival = nodes.get('a6_archival');
  assert.equal(archival._ready, true);
  assert.equal(archival._loadError, null);
  assert.equal(archival._renderGate, ctx.renderGate);

  const mpm = nodes.get('a4_mpm');
  assert.equal(mpm._renderGate, ctx.renderGate);
  assert.equal(mpm._planeMedias.length, 3);
  for (const pm of mpm._planeMedias) {
    assert.equal(pm._ready, true, `Expected plane ${pm.id} _ready === true`);
    assert.equal(pm._loadError, null, `Expected plane ${pm.id} _loadError === null`);
  }

  // 2. RenderGate wiring on all 8 async / SvgIcon-backed nodes
  for (const id of ['a1_callout', 'a1_cite', 'a3_callout', 'a4_vietnam_map', 'a4_mpm', 'a4_lower_third', 'a4_cite', 'a6_archival']) {
    const node = nodes.get(id);
    assert.ok(node, `Missing node ${id}`);
    assert.equal(node._renderGate, ctx.renderGate, `Expected ${id}._renderGate === ctx.renderGate`);
  }

  // 3. EditorialCallout kickerColor applied (not dropped mutedColor)
  assert.equal(nodes.get('a1_callout').kickerColor, '#D4D4D8');
  assert.equal(nodes.get('a3_callout').kickerColor, '#D4D4D8');

  // 4. Zero voiceover truncation & zero os.tmpdir()/wave5-living-explainer-vo leak
  let tmpVoExists = true;
  try {
    await fs.access(voTmpDir);
  } catch {
    tmpVoExists = false;
  }
  assert.equal(tmpVoExists, false, 'setup() without voiceoverDir must not create os.tmpdir()/wave5-living-explainer-vo');

  const brief = JSON.parse(await fs.readFile(path.join(SCENE_DIR, 'director-brief.json'), 'utf8'));
  assert.equal(ctx.timeline.voiceTracks.length, 30);
  let truncCount = 0;
  for (let i = 0; i < brief.beats.length; i++) {
    const vb = brief.beats[i];
    const vt = ctx.timeline.voiceTracks[i];
    const slotCap = Math.max(0.2, vb.end - vb.start - 0.05);
    if (vt.durationSec >= slotCap - 1e-6) truncCount++;
    assert.ok(vt.adapterResult?.pcm?.left instanceof Float32Array, `Expected inline PCM on ${vb.id}`);
  }
  assert.equal(truncCount, 0, `Expected 0 truncated voice beats, got ${truncCount}`);

  // 5. scoreRetentionPacing(ctx.timeline) supports Map beats (>= 85) + Act II mid-act SFX cue
  const tlPacing = scoreRetentionPacing(ctx.timeline);
  assert.ok(tlPacing.score >= 85, `Expected scoreRetentionPacing(ctx.timeline) >= 85, got ${tlPacing.score}`);
  const act2MidPing = (ctx.timeline.sfxEvents ?? []).filter(
    (ev) => Math.abs((ev.time ?? 0) - 24.5) < 0.05 && ev.preset === 'ping',
  );
  assert.equal(act2MidPing.length, 1, 'Expected mid-Act-II ping SFX cue at t=24.5s');

  // 6. AssetAuditor + OfflineMixer + AudioAuditor pass with inline PCM voice tracks
  const assetAudit = await auditAssets({
    stage: ctx.stage,
    timeline: ctx.timeline,
    rootDir: REPO_ROOT,
    sceneDir: SCENE_DIR,
  });
  assert.equal((assetAudit.errors ?? []).length, 0, JSON.stringify(assetAudit.errors));

  const mixer = new OfflineMixer({ sampleRate: 48000, mastering: true });
  const mixed = await mixer.mix(ctx.timeline, { durationSec: 90 });
  const audioAudit = auditAudioMix(mixed, ctx.timeline.toAudioEventGraph());
  assert.equal((audioAudit.errors ?? []).length, 0, JSON.stringify(audioAudit.errors));
});

test('W5-M6 CLI full 4-auditor --full passes cleanly without leaking fremion-* temp dirs', async () => {
  const beforeTemp = new Set(
    (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('fremion-')),
  );

  const { stdout } = await execFileAsync(
    process.execPath,
    [path.join(REPO_ROOT, 'bin', 'fremion.js'), 'audit', path.join('scenes', 'wave5-living-explainer', 'scene.js'), '--full'],
    { cwd: REPO_ROOT, maxBuffer: 4 * 1024 * 1024 },
  );
  assert.match(stdout, /Full QA audit PASSED/);

  const afterTemp = (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('fremion-'));
  const leaked = afterTemp.filter((name) => !beforeTemp.has(name));
  assert.equal(leaked.length, 0, `Leaked fremion-* temp dirs: ${leaked.join(', ')}`);
});
