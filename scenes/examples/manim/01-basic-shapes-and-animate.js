/**
 * Tutorial 01 — Basic Shapes, VGroup, Create, node.animate, ReplacementTransform & FadeOut
 *
 * Run in Browser Studio:
 *   node bin/fremion.js studio scenes/examples/manim/01-basic-shapes-and-animate.js
 * Visual QA audit:
 *   node bin/fremion.js audit scenes/examples/manim/01-basic-shapes-and-animate.js
 */

import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  Text,
  Circle,
  Square,
  VGroup,
  Create,
  FadeIn,
  FadeOut,
  ReplacementTransform,
  RIGHT,
  UP,
  scaleVec,
} from '../../../src/index.js';

export class BasicShapesAndAnimateScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.25;
    this.stage.radialGlow = 0.04;

    const title = new Title('01 · Hình cơ bản & node.animate', {
      id: 'tut01_title',
      y: -405,
      fontSize: 40,
    });

    const circle = new Circle({
      id: 'tut01_circle',
      radius: 90,
      color: PALETTE.accentSlate,
      fillOpacity: 0.14,
      strokeWidth: 3.5,
      x: -260,
      y: 10,
    });

    const square = new Square({
      id: 'tut01_square',
      sideLength: 165,
      color: PALETTE.ink,
      fillOpacity: 0.08,
      strokeWidth: 3.5,
      x: 260,
      y: 10,
    });

    const shapes = new VGroup(circle, square, { id: 'tut01_group' });

    const caption = new Text('Create  →  node.animate  →  ReplacementTransform  →  FadeOut', {
      id: 'tut01_caption',
      x: 0,
      y: 355,
      fontSize: 24,
      color: PALETTE.inkMuted,
    });

    this.add(shapes);
    this.play(
      new FadeIn(title, { runTime: 0.45 }),
      new FadeIn(caption, { runTime: 0.45 }),
    );

    this.timeline.sfx('whoosh', { at: this.time, gain: 0.28, seed: 101 });
    this.play(
      new Create(circle, { runTime: 0.85 }),
      new Create(square, { runTime: 0.85 }),
    );

    const delta = [
      scaleVec(RIGHT, 75)[0],
      scaleVec(UP, 30)[1],
    ];
    this.timeline.sfx('chime', { at: this.time, gain: 0.24, seed: 102 });
    this.play(
      circle.animate.shift(delta).scale(1.15).setColor(PALETTE.accentAmber),
      { runTime: 0.9 },
    );

    const diamond = new Square({
      id: 'tut01_diamond',
      sideLength: 160,
      color: PALETTE.accentSlate,
      fillOpacity: 0.16,
      strokeWidth: 3.5,
      x: 260,
      y: 10,
      rotation: Math.PI / 4,
    });

    this.timeline.sfx('whoosh', { at: this.time, gain: 0.26, seed: 103 });
    this.play(new ReplacementTransform(square, diamond, { runTime: 0.9 }));
    this.wait(0.35);

    this.play(new FadeOut(diamond, { runTime: 0.55 }));
    this.wait(0.3);
  }
}

export default defineScene(BasicShapesAndAnimateScene, {
  id: 'manim_tut_01_basic_shapes',
  fps: 60,
});
