/**
 * Tutorial 02 — MathTex, Write, TransformMatchingTex, Indicate, Circumscribe & MathTable
 *
 * Run in Browser Studio:
 *   node bin/fremion.js studio scenes/examples/manim/02-math-tex-and-matching.js
 * Visual QA audit:
 *   node bin/fremion.js audit scenes/examples/manim/02-math-tex-and-matching.js
 */

import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  MathTex,
  MarkupText,
  MathTable,
  Write,
  FadeIn,
  TransformMatchingTex,
  Indicate,
  Circumscribe,
} from '../../../src/index.js';

export class MathTexAndMatchingScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.25;
    this.stage.radialGlow = 0.04;

    const title = new Title('02 · Công thức KaTeX, TransformMatchingTex & MathTable', {
      id: 'tut02_title',
      y: -405,
      fontSize: 38,
    });

    const eq1 = new MathTex(['a^2', '+', 'b^2', '=', 'c^2'], {
      id: 'tut02_eq1',
      x: 0,
      y: -175,
      fontSize: 56,
      color: PALETTE.inkPure,
    });

    const eq2 = new MathTex(['c^2', '=', 'a^2', '+', 'b^2'], {
      id: 'tut02_eq2',
      x: 0,
      y: -175,
      fontSize: 56,
      color: PALETTE.inkPure,
    });

    const table = new MathTable({
      id: 'tut02_table',
      x: 0,
      y: 135,
      headers: ['\\text{Bộ ba}', 'a^2', 'b^2', 'c^2'],
      rows: [
        ['(3, 4, 5)', '9', '16', '25'],
        ['(5, 12, 13)', '25', '144', '169'],
      ],
      colWidths: [210, 125, 125, 125],
      rowHeight: 58,
      headerHeight: 56,
      fontSize: 24,
      borderColor: '#27272A',
      headerColor: PALETTE.accentSlate,
      textColor: PALETTE.ink,
    });

    const note = new MarkupText(
      '<b>Định lý Pythagoras</b> · <span color="#EAB308">Khớp tự động từng thành phần</span> công thức',
      {
        id: 'tut02_note',
        x: 0,
        y: 370,
        fontSize: 24,
        color: PALETTE.inkMuted,
      },
    );

    this.play(
      new FadeIn(title, { runTime: 0.4 }),
      new Write(eq1, { runTime: 0.95 }),
    );

    this.timeline.sfx('whoosh', { at: this.time, gain: 0.25, seed: 201 });
    this.play(new TransformMatchingTex(eq1, eq2, { runTime: 1.0, pathArc: 0.55 }));

    this.timeline.sfx('chime', { at: this.time, gain: 0.24, seed: 202 });
    this.play(new Indicate(eq2, { runTime: 0.65, color: PALETTE.accentAmber, scaleFactor: 1.12 }));

    this.play(
      new Circumscribe(eq2, { runTime: 0.85, color: PALETTE.accentAmber }),
      new FadeIn(table, { runTime: 0.65 }),
      new FadeIn(note, { runTime: 0.55 }),
    );

    this.wait(0.6);
  }
}

export default defineScene(MathTexAndMatchingScene, {
  id: 'manim_tut_02_math_tex_matching',
  fps: 60,
});
