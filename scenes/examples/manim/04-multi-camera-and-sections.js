/**
 * Tutorial 04 — MovingCamera, trackNode, MultiCamera.pictureInPicture, Sections & ChangeSpeed
 *
 * Run in Browser Studio:
 *   node bin/fremion.js studio scenes/examples/manim/04-multi-camera-and-sections.js
 * Render a single section:
 *   node bin/fremion.js render scenes/examples/manim/04-multi-camera-and-sections.js --section closeup --out closeup.mp4
 * Visual QA audit:
 *   node bin/fremion.js audit scenes/examples/manim/04-multi-camera-and-sections.js
 */

import {
  PALETTE,
  Scene,
  defineScene,
  MovingCamera,
  MultiCamera,
  Title,
  Circle,
  Dot,
  Text,
  Create,
  FadeIn,
  MoveAlongPath,
  ChangeSpeed,
} from '../../../src/index.js';

export class MultiCameraAndSectionsScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.22;
    this.stage.radialGlow = 0.04;

    const mainCam = new MovingCamera({ x: 0, y: 0, zoom: 1.0 });
    const pipCam = new MovingCamera({ x: -240, y: 0, zoom: 1.9 });
    const multiCam = MultiCamera.pictureInPicture(mainCam, pipCam, {
      corner: 'bottom-right',
      pipWidth: 420,
      pipHeight: 236,
      margin: 48,
      borderColor: PALETTE.accentAmber,
      borderWidth: 2,
      cornerRadius: 10,
      label: 'Cận cảnh quỹ đạo',
    });
    this.setCamera(multiCam);

    const title = new Title('04 · MultiCamera PiP, Theo dõi Quỹ đạo & Phân đoạn', {
      id: 'tut04_title',
      y: -405,
      fontSize: 36,
      overlay: true,
    });
    this.stage.hud.add(title);

    const orbit = new Circle({
      id: 'tut04_orbit',
      radius: 175,
      color: PALETTE.accentSlate,
      fillOpacity: 0.05,
      strokeWidth: 3,
      x: -200,
      y: 25,
      meta: { allowOverlap: true },
    });

    const startPt = orbit.pointAtAngle(0);
    const satellite = new Dot({
      id: 'tut04_satellite',
      point: [startPt.x, startPt.y],
      radius: 14,
      color: PALETTE.accentAmber,
      fillOpacity: 1,
      meta: { allowOverlap: true },
    });

    const status = new Text('Section: overview → closeup · ChangeSpeed + trackNode', {
      id: 'tut04_status',
      x: -200,
      y: 350,
      fontSize: 22,
      color: PALETTE.inkMuted,
      overlay: true,
    });
    this.stage.hud.add(status);

    pipCam.trackNode(satellite);

    // Section 1: overview
    this.nextSection('overview');
    this.add(satellite);
    this.play(
      new FadeIn(title, { runTime: 0.4 }),
      new Create(orbit, { runTime: 0.7 }),
      new FadeIn(status, { runTime: 0.4 }),
    );

    this.timeline.sfx('whoosh', { at: this.time, gain: 0.25, seed: 401 });
    this.play(
      new ChangeSpeed(
        new MoveAlongPath(satellite, orbit, { runTime: 2.0 }),
        { 0: 1.6, 0.5: 0.45, 1: 1.6 },
      ),
    );

    // Section 2: closeup
    this.nextSection('closeup');
    this.timeline.sfx('chime', { at: this.time, gain: 0.22, seed: 402 });
    this.timeline.to(mainCam, { x: -120, y: 15, zoom: 1.18 }, {
      at: this.time,
      duration: 1.0,
      ease: 'power3.inOut',
    });
    this.wait(1.3);
  }
}

export default defineScene(MultiCameraAndSectionsScene, {
  id: 'manim_tut_04_multicamera_sections',
  fps: 60,
});
