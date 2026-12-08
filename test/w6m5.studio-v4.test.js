import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  AssetRegistry,
  OfflineMixer,
  decodeWav,
  auditAudioMix,
  auditAssets,
  auditSimulations,
  validateDirectorBrief,
  scoreRetentionPacing,
  Composition,
  StickCharacterRig,
} from '../src/index.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const SHOWCASE_SCENE = path.join(REPO_ROOT, 'scenes', 'wave6-character-showcase', 'scene.js');
const SHOWCASE_BRIEF = path.join(REPO_ROOT, 'scenes', 'wave6-character-showcase', 'director-brief.json');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
    json: text ? JSON.parse(text) : null,
  };
}

function collectNodeSnapshot(comp) {
  const snap = {};
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.id) {
      snap[n.id] = {
        x: Number((n.x ?? 0).toFixed(4)),
        y: Number((n.y ?? 0).toFixed(4)),
        opacity: Number((n.opacity ?? 1).toFixed(4)),
        visible: n.visible !== false,
      };
      if (n instanceof StickCharacterRig || typeof n.getJointPositions === 'function') {
        const joints = n.getJointPositions();
        snap[n.id].joints = {};
        for (const [jk, jv] of Object.entries(joints)) {
          if (jv && typeof jv.x === 'number' && typeof jv.y === 'number') {
            snap[n.id].joints[jk] = {
              x: Number(jv.x.toFixed(4)),
              y: Number(jv.y.toFixed(4)),
            };
          }
        }
        snap[n.id].expression = n.expression;
        snap[n.id].characterFps = n.characterFps;
      }
    }
    if (n._planeNodes instanceof Map) {
      for (const pn of n._planeNodes.values()) walk(pn);
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walk(ch);
    }
  };
  walk(comp.stage?.root);
  walk(comp.stage?.hud);
  return snap;
}

describe('W6-M5: Browser Studio v4 Character Director UI & 60fps Flagship Showcase', () => {
  it('whitelists /character-panel.js, serves offline pose/action JSON, and preserves loopback Host/CSRF invariants', async () => {
    const desktopToken = 'w6m5_test_desktop_token_123';
    const server = await startStudioServer(SHOWCASE_SCENE, {
      port: 0,
      watch: false,
      desktopMode: true,
      desktopToken,
    });
    try {
      // 1. /character-panel.js static JS route
      const panelRes = await fetch(`${server.url}/character-panel.js`);
      assert.equal(panelRes.status, 200);
      assert.match(panelRes.headers.get('content-type') || '', /application\/javascript/);
      assert.equal(panelRes.headers.get('cache-control'), 'no-store');
      const panelText = await panelRes.text();
      assert.match(panelText, /export class CharacterPanelController/);

      // 2. /assets/manifest.json + pose & action JSON routes
      const manifestRes = await fetchJson(`${server.url}/assets/manifest.json`);
      assert.equal(manifestRes.status, 200);
      assert.match(manifestRes.headers.get('content-type') || '', /application\/json/);
      const poses = manifestRes.json.assets.filter((a) => a.category === 'pose');
      const actions = manifestRes.json.assets.filter((a) => a.category === 'action');
      assert.equal(poses.length, 32);
      assert.equal(actions.length, 18);

      const poseRes = await fetchJson(`${server.url}/${poses[0].path}`);
      assert.equal(poseRes.status, 200);
      assert.match(poseRes.headers.get('content-type') || '', /application\/json/);

      const actionRes = await fetchJson(`${server.url}/${actions[0].path}`);
      assert.equal(actionRes.status, 200);
      assert.match(actionRes.headers.get('content-type') || '', /application\/json/);

      // 3. index.html contains CSRF meta tag, #character-director-section, and #open-scene-btn
      const indexRes = await fetch(`${server.url}/`);
      assert.equal(indexRes.status, 200);
      assert.equal(indexRes.headers.get('cache-control'), 'no-store');
      const html = await indexRes.text();
      assert.match(html, /<meta\s+name="fremion-csrf-token"/);
      assert.match(html, /id="character-director-section"/);
      assert.match(html, /id="open-scene-btn"/);

      // 4. Loopback Host validation preserved on mutating desktop API
      const evilStatus = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: server.port,
          path: '/api/desktop/shutdown',
          method: 'POST',
          headers: {
            Host: `evil.example:${server.port}`,
            'X-Fremion-Desktop-Token': desktopToken,
          },
        }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(evilStatus, 403);
    } finally {
      await server.close();
    }
  });

  it('keeps Studio v4 UI and showcase scene 100% free of Math.random, Date.now, Georgia, and external URLs', async () => {
    const files = [
      'src/studio/ui/character-panel.js',
      'src/studio/ui/stage-gizmo.js',
      'src/studio/ui/dope-sheet.js',
      'src/studio/ui/studio.js',
      'src/studio/ui/studio.css',
      'src/studio/ui/index.html',
      'scenes/wave6-character-showcase/scene.js',
      'scenes/wave6-character-showcase/director-brief.json',
    ];
    for (const rel of files) {
      const content = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
      assert.equal(content.normalize('NFC'), content, `${rel} must be NFC-normalized`);
      assert.equal(/\bMath\.random\s*\(/.test(content), false, `${rel} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(content), false, `${rel} must not use Date.now()`);
      assert.equal(/\bGeorgia\b/i.test(content), false, `${rel} must not use Georgia`);
      assert.equal(/https?:\/\//i.test(content), false, `${rel} must not reference remote URLs`);
    }
  });

  it('CharacterPanelController, StageGizmoController, and DopeSheetController work cleanly in Chromium DOM', async () => {
    const server = await startStudioServer(SHOWCASE_SCENE, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(server.url);
        await sleep(300);

        // Wait for showcase scene & Character Director UI to finish loading
        let ready = false;
        for (let i = 0; i < 40; i++) {
          ready = await cdp.evaluate(() => {
            const panel = document.querySelector('#character-director-panel');
            return Boolean(
              panel
              && panel.querySelector('[data-char-action="apply-pose"]')
              && panel.querySelector('[data-char-fps="60"]'),
            );
          });
          if (ready) break;
          await sleep(150);
        }
        assert.equal(ready, true, 'Studio v4 Character Director panel did not finish loading');

        // A. Unit-level browser verification of CharacterPanelController (nested Group rig, NFD search, destroy)
        const charPanelRes = await cdp.evaluate(async () => {
          const { Stage, Timeline, Group, StickCharacterRig } = await import('/src/index.js');
          const { CharacterPanelController, detectStickCharacterRigs } = await import('/character-panel.js');

          const stage = new Stage({ width: 1920, height: 1080 });
          const tl = new Timeline({ fps: 60, duration: 5 });
          const topRig = new StickCharacterRig({ id: 'rig_top', characterFps: 60 });
          const nestedGroup = new Group({ id: 'grp_nested' });
          const nestedRig = new StickCharacterRig({ id: 'rig_nested', characterFps: 24 });
          nestedGroup.add(nestedRig);
          stage.add(topRig, nestedGroup);
          tl.registerTarget(topRig);
          tl.registerTarget(nestedRig);

          const detected = detectStickCharacterRigs(stage).map((r) => r.id);

          const host = document.createElement('div');
          document.body.appendChild(host);

          let fpsEvents = 0;
          let exprEvents = 0;
          let poseEvents = 0;
          let previewEvents = 0;
          let scheduleEvents = 0;
          let clearIkEvents = 0;

          const ctrl = new CharacterPanelController({
            container: host,
            getStage: () => stage,
            getTimeline: () => tl,
            getCurrentTime: () => 2.5,
            onChangeFps: () => { fpsEvents += 1; },
            onChangeExpression: () => { exprEvents += 1; },
            onApplyPose: () => { poseEvents += 1; },
            onPreviewAction: () => { previewEvents += 1; },
            onScheduleAction: () => { scheduleEvents += 1; },
            onClearIk: () => { clearIkEvents += 1; },
          });

          const loaded = await ctrl.loadLibrary({ verifySha256: false });

          // Switch selected rig to nestedRig
          const rigSelect = host.querySelector('[data-char-control="rig-select"]');
          rigSelect.value = 'rig_nested';
          rigSelect.dispatchEvent(new Event('change'));

          // Toggle FPS -> 12 -> 60
          host.querySelector('[data-char-fps="12"]').click();
          const fpsAfter12 = nestedRig.characterFps;
          host.querySelector('[data-char-fps="60"]').click();
          const fpsAfter60 = nestedRig.characterFps;

          // Expression select
          const exprSel = host.querySelector('[data-char-control="expression-select"]');
          exprSel.value = 'excited';
          exprSel.dispatchEvent(new Event('change'));
          const exprAfter = nestedRig.expression;

          // Category filter + NFD search normalization ('đẩy' in NFD)
          const searchInput = host.querySelector('[data-char-control="search-input"]');
          searchInput.value = 'đẩy'.normalize('NFD');
          searchInput.dispatchEvent(new Event('input'));
          const nfdFilteredCount = host.querySelectorAll('[data-pose-id], [data-action-id]').length;

          // Reset filter & apply pose + preview action + schedule action + clear IK
          searchInput.value = '';
          searchInput.dispatchEvent(new Event('input'));
          host.querySelector('[data-char-action="apply-pose"]').click();
          host.querySelector('[data-char-action="preview-action"]').click();
          host.querySelector('[data-char-action="schedule-action"]').click();
          nestedRig.setIkTarget('handR', { x: 40, y: -20 });
          host.querySelector('[data-char-control="clear-ik"]').click();
          const handRCleared = nestedRig.ikTargets?.handR ?? null;

          // Verify destroy() cleans listeners (clicking old detached button does not increment)
          const oldFpsBtn = host.querySelector('[data-char-fps="12"]');
          ctrl.destroy();
          oldFpsBtn.click();
          const fpsEventsAfterDestroy = fpsEvents;
          host.remove();

          return {
            detected,
            poseCount: loaded.poses.length,
            actionCount: loaded.actions.length,
            fpsAfter12,
            fpsAfter60,
            exprAfter,
            nfdFilteredCount,
            fpsEvents,
            fpsEventsAfterDestroy,
            exprEvents,
            poseEvents,
            previewEvents,
            scheduleEvents,
            clearIkEvents,
            handRCleared,
          };
        });

        assert.deepEqual(charPanelRes.detected, ['rig_top', 'rig_nested']);
        assert.equal(charPanelRes.poseCount, 32);
        assert.equal(charPanelRes.actionCount, 18);
        assert.equal(charPanelRes.fpsAfter12, 12);
        assert.equal(charPanelRes.fpsAfter60, 60);
        assert.equal(charPanelRes.exprAfter, 'excited');
        assert.ok(charPanelRes.nfdFilteredCount >= 1, 'Expected NFD search "đẩy" to match NFC pose/action');
        assert.equal(charPanelRes.fpsEvents, 2);
        assert.equal(charPanelRes.fpsEventsAfterDestroy, 2);
        assert.equal(charPanelRes.exprEvents, 1);
        assert.equal(charPanelRes.poseEvents, 1);
        assert.equal(charPanelRes.previewEvents, 1);
        assert.equal(charPanelRes.scheduleEvents, 1);
        assert.equal(charPanelRes.clearIkEvents, 1);
        assert.equal(charPanelRes.handRCleared, null);

        // B. DopeSheetController contract: empty -> 3 rows; populated -> 4 rows + footLock + expr + nudge
        const dsRes = await cdp.evaluate(async () => {
          const { DopeSheetController } = await import('/dope-sheet.js');
          const host = document.createElement('div');
          host.style.width = '800px';
          host.style.height = '240px';
          const tracksEl = document.createElement('div');
          tracksEl.style.width = '800px';
          host.appendChild(tracksEl);
          document.body.appendChild(host);

          const seeks = [];
          const commits = [];
          const ds = new DopeSheetController({
            container: host,
            tracksEl,
            getDurationSec: () => 10,
            getFps: () => 60,
            getDurationInFrames: () => 600,
            onSeek: (t) => seeks.push(t),
            onNudgeCommit: (ev) => commits.push(ev),
          });

          // 1. Empty characterActions -> 3 rows only
          ds.setData({
            tweens: [{ id: 'tw1', targetId: 'n1', start: 0, end: 2 }],
            beats: [{ id: 'b1', start: 0, end: 2 }],
            markers: [{ id: 'm1', time: 1, label: 'Start' }],
            characterActions: [],
          });
          const rowsWithoutActions = host.querySelectorAll('[data-track]').length;

          // 2. Populated characterActions -> 4 rows with footLock + expression ticks
          ds.setData({
            tweens: [{ id: 'tw1', targetId: 'n1', start: 0, end: 2 }],
            beats: [{ id: 'b1', start: 0, end: 2 }],
            markers: [{ id: 'm1', time: 1, label: 'Start' }],
            characterActions: [
              {
                id: 'act_0',
                rigId: 'rig_top',
                actionIndex: 0,
                actionOrder: 7,
                label: 'walk_cycle_60',
                start: 1.0,
                end: 3.0,
                footLock: {
                  left: [[1.2, 1.5]],
                  right: [[1.8, 2.1]],
                },
                expressionBeats: [
                  { time: 2.2, expression: 'excited' },
                ],
              },
            ],
          });
          const rowsWithActions = host.querySelectorAll('[data-track]').length;
          const actionTrackExists = Boolean(host.querySelector('[data-track="character-actions"]'));
          const footLeft = host.querySelectorAll('[data-ds-footlock="left"]').length;
          const footRight = host.querySelectorAll('[data-ds-footlock="right"]').length;
          const exprTicks = host.querySelectorAll('[data-ds-expression]').length;

          const clipEl = host.querySelector('[data-ds-char-action]');
          const rect = clipEl.getBoundingClientRect();
          // Click to seek
          clipEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, clientX: rect.left + 10, clientY: rect.top + 5, button: 0,
          }));
          window.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, clientX: rect.left + 10, clientY: rect.top + 5, button: 0,
          }));

          // Drag +40px to nudge
          clipEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, clientX: rect.left + 10, clientY: rect.top + 5, button: 0,
          }));
          window.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, clientX: rect.left + 50, clientY: rect.top + 5,
          }));
          window.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, clientX: rect.left + 50, clientY: rect.top + 5, button: 0,
          }));

          ds.dispose();
          host.remove();
          return {
            rowsWithoutActions,
            rowsWithActions,
            actionTrackExists,
            footLeft,
            footRight,
            exprTicks,
            seeks,
            commits,
          };
        });

        assert.equal(dsRes.rowsWithoutActions, 3);
        assert.equal(dsRes.rowsWithActions, 4);
        assert.equal(dsRes.actionTrackExists, true);
        assert.equal(dsRes.footLeft, 1);
        assert.equal(dsRes.footRight, 1);
        assert.equal(dsRes.exprTicks, 1);
        assert.ok(dsRes.seeks.includes(60), `Expected seek to frame 60, got ${JSON.stringify(dsRes.seeks)}`);
        assert.equal(dsRes.commits.length, 1);
        assert.equal(dsRes.commits[0].kind, 'characterAction');
        assert.equal(dsRes.commits[0].rigId, 'rig_top');
        assert.equal(dsRes.commits[0].actionOrder, 7);
        assert.ok(dsRes.commits[0].deltaSec > 0.1, 'Expected positive deltaSec from rightward drag');

        // C. StageGizmoController IK handles world->local invertMatrix math & Escape rollback
        const gizmoRes = await cdp.evaluate(async () => {
          const { StageGizmoController } = await import('/stage-gizmo.js');
          const { Stage, StickCharacterRig } = await import('/src/index.js');

          const stage = new Stage({ width: 1920, height: 1080 });
          const rig = new StickCharacterRig({
            id: 'rig_gizmo_test',
            x: 200,
            y: -100,
            scaleX: 2,
            scaleY: 2,
            height: 200,
            characterFps: 60,
          });
          stage.add(rig);
          rig.getWorldMatrix();

          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('viewBox', '0 0 1920 1080');
          svg.style.width = '1920px';
          svg.style.height = '1080px';
          svg.style.position = 'fixed';
          svg.style.left = '0';
          svg.style.top = '0';
          document.body.appendChild(svg);

          const previews = [];
          const commits = [];
          const gizmo = new StageGizmoController({
            svg,
            getStageContext: () => ({
              stage,
              camera: stage.camera,
              width: 1920,
              height: 1080,
              fps: 60,
              currentFrame: 0,
            }),
            snapEnabled: false,
            onPreviewCharacterIk: (ev) => previews.push({ limb: ev.limb, cancelled: Boolean(ev.cancelled), localPt: ev.localPt }),
            onCommitCharacterIk: (ev) => commits.push({ limb: ev.limb, localPt: ev.localPt, worldPt: ev.worldPt }),
          });
          gizmo.selectNode('rig_gizmo_test');

          const handles = [...svg.querySelectorAll('[data-gizmo-handle]')].map((el) => el.getAttribute('data-gizmo-handle'));

          // Test drag + Escape rollback on ik-handL
          const handLHandle = svg.querySelector('[data-gizmo-handle="ik-handL"]');
          const hRect = handLHandle.getBoundingClientRect();
          const cx0 = hRect.left + hRect.width / 2;
          const cy0 = hRect.top + hRect.height / 2;
          handLHandle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cx0, clientY: cy0, button: 0 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: cx0 + 40, clientY: cy0 + 20 }));
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const cancelledAfterEsc = previews.some((p) => p.cancelled === true);
          const handLAfterEsc = rig.ikTargets?.handL ?? null;

          // Test commit drag on ik-handR (+40, +20 in SVG logical space -> +20, +10 local delta due to scaleX/Y=2)
          const handRHandle = svg.querySelector('[data-gizmo-handle="ik-handR"]');
          const rRect = handRHandle.getBoundingClientRect();
          const rx0 = rRect.left + rRect.width / 2;
          const ry0 = rRect.top + rRect.height / 2;
          const svgBox = svg.getBoundingClientRect();
          const initialLocalHandR = rig.getJointPositions().handR;
          handRHandle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: rx0, clientY: ry0, button: 0 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rx0 + 40, clientY: ry0 + 20 }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: rx0 + 40, clientY: ry0 + 20, button: 0 }));

          const committedHandR = commits.find((c) => c.limb === 'handR');
          const liveIkHandR = rig.ikTargets?.handR ?? null;

          // Test headLookAt handle drag
          const headHandle = svg.querySelector('[data-gizmo-handle="ik-headLookAt"]');
          const headRect = headHandle.getBoundingClientRect();
          headHandle.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, clientX: headRect.left + headRect.width / 2, clientY: headRect.top + headRect.height / 2, button: 0,
          }));
          window.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, clientX: headRect.left + headRect.width / 2 + 50, clientY: headRect.top + headRect.height / 2 - 20,
          }));
          window.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, clientX: headRect.left + headRect.width / 2 + 50, clientY: headRect.top + headRect.height / 2 - 20, button: 0,
          }));
          const committedHead = commits.find((c) => c.limb === 'headLookAt');

          gizmo.dispose();
          svg.remove();
          return {
            handles,
            cancelledAfterEsc,
            handLAfterEsc,
            svgBoxWidth: svgBox.width,
            initialLocalHandR,
            committedHandR,
            liveIkHandR,
            committedHead,
          };
        });

        for (const reqHandle of ['ik-handL', 'ik-handR', 'ik-footL', 'ik-footR', 'ik-headLookAt']) {
          assert.ok(gizmoRes.handles.includes(reqHandle), `Missing IK gizmo handle "${reqHandle}"`);
        }
        assert.equal(gizmoRes.cancelledAfterEsc, true);
        assert.equal(gizmoRes.handLAfterEsc, null);
        assert.ok(gizmoRes.committedHandR, 'Expected commit event for ik-handR');
        assert.ok(gizmoRes.liveIkHandR, 'Expected live ikTargets.handR to be set');
        // Because rig has scaleX=2, scaleY=2, a +40,+20 stage delta maps to +20,+10 local delta
        assert.ok(Math.abs((gizmoRes.liveIkHandR.x - gizmoRes.initialLocalHandR.x) - 20) < 2.5);
        assert.ok(Math.abs((gizmoRes.liveIkHandR.y - gizmoRes.initialLocalHandR.y) - 10) < 2.5);
        assert.ok(gizmoRes.committedHead, 'Expected commit event for ik-headLookAt');

        // D. Live Studio integration: IK Escape rollback, footLock IK override, Apply Pose -> Schedule/Preview Action
        const liveStudioRes = await cdp.evaluate(async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const panel = document.querySelector('#character-director-panel');
          const rigSel = panel.querySelector('[data-char-control="rig-select"]');
          rigSel.value = 'rig_60fps';
          rigSel.dispatchEvent(new Event('change', { bubbles: true }));
          await wait(30);

          // 1. Live Studio IK Escape rollback must NOT be re-applied by characterOverrides
          const handR0 = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="ik-handR"]');
          const h0 = {
            cx: Number(handR0.getAttribute('cx')),
            cy: Number(handR0.getAttribute('cy')),
          };
          const h0Box = handR0.getBoundingClientRect();
          const hx = h0Box.left + h0Box.width / 2;
          const hy = h0Box.top + h0Box.height / 2;
          handR0.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: hx, clientY: hy, button: 0 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: hx + 45, clientY: hy - 25 }));
          const handRMoved = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="ik-handR"]');
          const movedDelta = Math.hypot(
            Number(handRMoved.getAttribute('cx')) - h0.cx,
            Number(handRMoved.getAttribute('cy')) - h0.cy,
          );
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await wait(30);
          const handRAfterEsc = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="ik-handR"]');
          const escError = Math.hypot(
            Number(handRAfterEsc.getAttribute('cx')) - h0.cx,
            Number(handRAfterEsc.getAttribute('cy')) - h0.cy,
          );

          // 2. Seek into rig_act2 footLock window (frame 500 -> 8.33s), drag ik-footL, then Clear IK
          const scrubber = document.querySelector('#frame-scrubber');
          scrubber.value = '500';
          scrubber.dispatchEvent(new Event('input', { bubbles: true }));
          await wait(30);
          rigSel.value = 'rig_act2';
          rigSel.dispatchEvent(new Event('change', { bubbles: true }));
          await wait(30);
          const footL0 = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="ik-footL"]');
          const f0 = {
            cx: Number(footL0.getAttribute('cx')),
            cy: Number(footL0.getAttribute('cy')),
          };
          const f0Box = footL0.getBoundingClientRect();
          const fx = f0Box.left + f0Box.width / 2;
          const fy = f0Box.top + f0Box.height / 2;
          footL0.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: fx, clientY: fy, button: 0 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: fx + 30, clientY: fy - 35 }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: fx + 30, clientY: fy - 35, button: 0 }));
          await wait(30);
          const footLAfterDrag = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="ik-footL"]');
          const footDragDelta = Math.hypot(
            Number(footLAfterDrag.getAttribute('cx')) - f0.cx,
            Number(footLAfterDrag.getAttribute('cy')) - f0.cy,
          );
          panel.querySelector('[data-char-control="clear-ik"]').click();
          await wait(30);
          const footLAfterClear = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="ik-footL"]');
          const footClearError = Math.hypot(
            Number(footLAfterClear.getAttribute('cx')) - f0.cx,
            Number(footLAfterClear.getAttribute('cy')) - f0.cy,
          );

          // 3. Apply Pose then Schedule Action & Preview Action on rig_60fps
          scrubber.value = '0';
          scrubber.dispatchEvent(new Event('input', { bubbles: true }));
          rigSel.value = 'rig_60fps';
          rigSel.dispatchEvent(new Event('change', { bubbles: true }));
          await wait(30);
          const beforeClips = document.querySelectorAll('#dope-sheet-panel [data-ds-char-action]').length;
          panel.querySelector('[data-char-action="apply-pose"]').click();
          panel.querySelector('[data-char-action="schedule-action"]').click();
          await wait(30);
          const afterScheduleClips = document.querySelectorAll('#dope-sheet-panel [data-ds-char-action]').length;
          const walkCard = [...panel.querySelectorAll('.fm-char-card[data-action-id]')].find((c) => c.dataset.actionId === 'walk_cycle_60') || panel;
          walkCard.querySelector('[data-char-action="preview-action"]').click();
          await wait(30);
          const afterPreview1Clips = document.querySelectorAll('#dope-sheet-panel [data-ds-char-action]').length;
          walkCard.querySelector('[data-char-action="preview-action"]').click();
          await wait(30);
          const afterPreview2Clips = document.querySelectorAll('#dope-sheet-panel [data-ds-char-action]').length;
          const readoutBeforePreview = 'Frame 0 / 1800 · 0.00s';
          const readoutAfterPreview = document.querySelector('#frame-readout')?.textContent || '';

          return {
            movedDelta,
            escError,
            footDragDelta,
            footClearError,
            beforeClips,
            afterScheduleClips,
            afterPreview1Clips,
            afterPreview2Clips,
            readoutBeforePreview,
            readoutAfterPreview,
          };
        });

        assert.ok(liveStudioRes.movedDelta > 15, `Expected drag move > 15, got ${liveStudioRes.movedDelta}`);
        assert.ok(liveStudioRes.escError < 1.5, `Expected Escape rollback to restore handle, err=${liveStudioRes.escError}`);
        assert.ok(liveStudioRes.footDragDelta > 15, `Expected ik-footL drag inside footLock window to move handle, got ${liveStudioRes.footDragDelta}`);
        assert.ok(liveStudioRes.footClearError < 1.5, `Expected Clear IK to restore footL to footLock pin, err=${liveStudioRes.footClearError}`);
        assert.equal(liveStudioRes.afterScheduleClips, liveStudioRes.beforeClips + 1);
        assert.equal(liveStudioRes.afterPreview1Clips, liveStudioRes.afterScheduleClips + 1);
        assert.equal(liveStudioRes.afterPreview2Clips, liveStudioRes.afterPreview1Clips, 'Repeated Preview Action must replace transient slot, not stack');
        assert.notEqual(liveStudioRes.readoutAfterPreview, liveStudioRes.readoutBeforePreview);
      });
    } finally {
      await server.close();
    }
  });

  it('QA regressions: characterAction nudge shifts playCharacterAction/footLock/SFX, bake preserves scheduled footLock, and stepped getLimbArcSample keeps sibling overrides', async () => {
    const repoFetch = async (urlStr) => {
      const rel = String(urlStr).replace(/^\/+/, '');
      const filePath = path.resolve(REPO_ROOT, rel);
      const buf = await fs.readFile(filePath);
      return {
        ok: true,
        status: 200,
        async json() { return JSON.parse(buf.toString('utf8')); },
        async text() { return buf.toString('utf8'); },
        async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
      };
    };
    const { Stage, Timeline, StickCharacterRig, PoseActionLibrary, playCharacterAction, sequenceCharacterActions, SwingSmear } = await import('../src/index.js');

    // 1. playCharacterAction & sequenceCharacterActions respond to DopeSheet nudge (+1.0s shift)
    const stage = new Stage({ width: 1920, height: 1080 });
    const tl = new Timeline({ fps: 60 });
    const lib = new PoseActionLibrary({ baseUrl: null, fetchFn: repoFetch });
    await lib.loadAll();

    const rigA = new StickCharacterRig({ id: 'rig_nudge_a', x: 0, y: 100, height: 180, characterFps: 12 });
    const rigB = new StickCharacterRig({ id: 'rig_nudge_b', x: 200, y: 100, height: 180, characterFps: 60 });
    stage.add(rigA, rigB);
    tl.registerRoot(stage.root);

    playCharacterAction(rigA, tl, 'action/walk_cycle_60', { at: 0.2, library: lib });
    rigA.captureInitialState();
    tl.bake();

    const actA = tl.actions[0];
    const origSfxTime = tl.sfxEvents.find((e) => e.label?.includes('walk_cycle_60'))?.time;
    const origLockStart = rigA.footLock.left[0].t0;
    actA.start = 1.2;
    actA.end = 2.0;
    actA.duration = 0.8;
    actA._shiftCharacterWindow(1.0);
    tl.bake();

    const shiftedSfxTime = tl.sfxEvents.find((e) => e.label?.includes('walk_cycle_60'))?.time;
    assert.ok(Math.abs((shiftedSfxTime - origSfxTime) - 1.0) < 1e-6, 'SFX cue time must shift by +1.0s');
    assert.ok(Math.abs((rigA.footLock.left[0].t0 - origLockStart) - 1.0) < 1e-6, 'footLock window must shift by +1.0s');

    tl.evaluateFrame(30); // t=0.5s < nudged start 1.2s -> must NOT stay frozen at final nudged pose
    const poseBefore = { ...rigA.pose };
    tl.evaluateFrame(96); // t=1.6s (midpoint of nudged [1.2, 2.0])
    const poseMid = { ...rigA.pose };
    assert.notDeepEqual(poseBefore, poseMid, 'Nudged playCharacterAction must animate inside new [1.2, 2.0] window');

    // 2. Stepped 12fps getLimbArcSample preserves sibling rig footLock & live IK overrides
    rigB.setIkTarget('handR', { x: 88, y: -44 });
    tl.evaluateFrame(96);
    rigB.setIkTarget('handR', { x: 88, y: -44 });
    rigA.footLock = { left: [[1.2, 1.9]], right: [] };
    tl._footLockPinCache?.clear?.();
    const smear = new SwingSmear({ id: 'smear_stepped', rig: rigA, limb: 'handR', timeline: tl });
    void smear;
    rigA.getLimbArcSample('handR', 1.55, 60, { space: 'local', timeline: tl }); // 1.55 != 96/60=1.60
    assert.deepEqual(rigB.ikTargets.handR, { x: 88, y: -44 }, 'Stepped sibling getLimbArcSample must preserve rigB IK override');
  });

  it('showcase passes DirectorBrief validation, seek-invariance, AssetRegistry, SimAuditor, and -14 LUFS mastering', async () => {
    const briefRaw = JSON.parse(await fs.readFile(SHOWCASE_BRIEF, 'utf8'));
    const validBrief = validateDirectorBrief(briefRaw);
    assert.equal(validBrief.fps, 60);
    assert.equal(validBrief.durationSec, 30);

    const pacing = scoreRetentionPacing(validBrief);
    assert.ok(pacing.score >= 85, `Expected retention pacing >= 85, got ${pacing.score}`);

    const repoFetch = async (urlStr) => {
      const rel = String(urlStr).replace(/^\/+/, '');
      const filePath = path.resolve(REPO_ROOT, rel);
      const buf = await fs.readFile(filePath);
      return {
        ok: true,
        status: 200,
        async json() { return JSON.parse(buf.toString('utf8')); },
        async text() { return buf.toString('utf8'); },
        async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
      };
    };

    const registry = new AssetRegistry({
      baseUrl: null,
      fetchFn: repoFetch,
    });
    await registry.load('assets/manifest.json');

    const mod = await import(pathToFileURL(SHOWCASE_SCENE).href);
    const comp = await Composition.fromScene(mod, {
      baseUrl: null,
      fetchFn: repoFetch,
      registry,
    });
    assert.equal(comp.fps, 60);
    assert.equal(comp.durationInFrames, 1800);

    const compCtx = await comp.setup({}, {
      baseUrl: null,
      fetchFn: repoFetch,
      registry,
    });

    // Seek invariance: 0 -> 1200 -> 300 -> 1200
    comp.evaluateFrame(0, compCtx);
    const snap0a = collectNodeSnapshot(compCtx);
    comp.evaluateFrame(1200, compCtx);
    const snap1200a = collectNodeSnapshot(compCtx);
    comp.evaluateFrame(300, compCtx);
    const snap300 = collectNodeSnapshot(compCtx);
    comp.evaluateFrame(1200, compCtx);
    const snap1200b = collectNodeSnapshot(compCtx);
    comp.evaluateFrame(0, compCtx);
    const snap0b = collectNodeSnapshot(compCtx);

    assert.deepEqual(snap1200b, snap1200a, 'Frame 1200 must be strictly seek-invariant');
    assert.deepEqual(snap0b, snap0a, 'Frame 0 must be strictly seek-invariant');
    assert.notDeepEqual(snap300, snap1200a, 'Frame 300 and 1200 should represent distinct acts');

    // Asset & Sim audits
    const assetReport = await auditAssets({ stage: compCtx.stage, registry, checkFonts: false, checkDisk: false });
    assert.equal(assetReport.passed, true, `Asset audit failed: ${JSON.stringify(assetReport.errors)}`);

    const rigAct4 = compCtx.stage.root.children.find((n) => n.id === 'rig_act4');
    assert.ok(rigAct4?._appliedAssetIds?.has('pose/proud_hips'), 'Expected Act 4 to include pose/proud_hips');
    assert.ok(rigAct4?._appliedAssetIds?.has('pose/salute_nod'), 'Expected Act 4 to include pose/salute_nod');

    const simReport = auditSimulations(compCtx.stage);
    assert.equal(simReport.passed, true, `Sim audit failed: ${JSON.stringify(simReport.errors)}`);

    // OfflineMixer -14 LUFS & <= -1.0 dBTP mastering
    const mixer = new OfflineMixer({ sampleRate: 48000 });
    const mixed = await mixer.mix(compCtx.timeline, {
      durationSec: 30,
      mastering: true,
    });
    const decoded = decodeWav(mixed.wavBytes);
    const audioReport = auditAudioMix(decoded, compCtx.timeline, {
      expectedDurationSec: 30,
      strictLoudness: true,
      strictTruePeak: true,
    });
    assert.equal(audioReport.passed, true, `Audio audit failed: ${JSON.stringify(audioReport.errors)}`);
    assert.ok(
      audioReport.metrics.integratedLufs >= -15.0 && audioReport.metrics.integratedLufs <= -13.0,
      `Expected -14 LUFS +/- 1.0, got ${audioReport.metrics.integratedLufs}`,
    );
    assert.ok(
      audioReport.metrics.truePeakDbtp <= -1.0,
      `Expected truePeakDbtp <= -1.0, got ${audioReport.metrics.truePeakDbtp}`,
    );
    assert.equal(audioReport.metrics.clippedSampleCount, 0);
  });
});
