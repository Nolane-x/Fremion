/**
 * Tutorial 03 — Axes.getArea (Crossing Curves), getRiemannRectangles, ValueTracker, AlwaysRedraw & DistributionPlot
 *
 * Run in Browser Studio:
 *   node bin/fremion.js studio scenes/examples/manim/03-calculus-and-riemann.js
 * Visual QA audit:
 *   node bin/fremion.js audit scenes/examples/manim/03-calculus-and-riemann.js
 */

import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  MathTex,
  Axes,
  ValueTracker,
  AlwaysRedraw,
  DistributionPlot,
  FadeIn,
} from '../../../src/index.js';

export class CalculusAndRiemannScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.25;
    this.stage.radialGlow = 0.04;

    const title = new Title('03 · Tích phân Riemann, ValueTracker & Phân phối Chuẩn', {
      id: 'tut03_title',
      y: -405,
      fontSize: 38,
    });

    const axes = new Axes({
      id: 'tut03_axes',
      x: -360,
      y: 20,
      width: 610,
      height: 410,
      xRange: [0, 3.2, 1],
      yRange: [0, 3.4, 1],
      axisColor: '#52525B',
      gridColor: '#18181B',
      showGrid: true,
    });

    const f = (x) => 0.35 * x * x + 0.45;
    const g = (x) => 1.15 + 0.45 * x;

    axes.plot(f, {
      id: 'tut03_curve_f',
      color: PALETTE.accentSlate,
      strokeWidth: 3,
      xRange: [0.1, 3.0],
    });
    axes.plot(g, {
      id: 'tut03_curve_g',
      color: PALETTE.ink,
      strokeWidth: 2.2,
      xRange: [0.1, 3.0],
    });

    // Crossing-curves shaded area (zero-bowtie bisected root splitting)
    axes.getArea(f, {
      id: 'tut03_crossing_area',
      xRange: [0.25, 2.85],
      boundedGraph: g,
      color: PALETTE.accentAmber,
      opacity: 0.24,
    });

    // Reactive Riemann rectangles driven by ValueTracker + AlwaysRedraw
    const dxTracker = new ValueTracker(0.55, { name: 'dx' });
    this.timeline.registerTracker?.(dxTracker);

    const riemannLayer = new AlwaysRedraw({
      id: 'tut03_riemann_redraw',
      x: 0,
      y: 0,
      builder: () => axes.getRiemannRectangles(f, {
        xRange: [0.25, 2.85],
        dx: dxTracker.value,
        colors: ['#27272A', '#52525B', '#A1A1AA'],
        fillOpacity: 0.25,
        stroke: PALETTE.accentSlate,
        strokeWidth: 1.5,
        inputSampleType: 'midpoint',
        attach: false,
      }),
    });
    axes.add(riemannLayer);

    const distPlot = new DistributionPlot({
      id: 'tut03_dist',
      distribution: 'normal',
      params: { mu: 0, sigma: 1 },
      x: 415,
      y: 20,
      width: 530,
      height: 330,
      color: PALETTE.accentSlate,
      strokeWidth: 2.8,
      shadedRegions: [
        { from: -1, to: 1, color: PALETTE.accentAmber, opacity: 0.38, label: '68.3%' },
      ],
      markers: [{ x: 0, label: 'μ = 0', color: PALETTE.ink }],
      title: 'Phân phối Chuẩn N(0, 1)',
      fontSize: 15,
    });

    const formula = new MathTex(
      '\\int_{a}^{b} f(x)\\,dx = \\lim_{\\Delta x \\to 0} \\sum_{i} f(x_i)\\,\\Delta x',
      {
        id: 'tut03_eq',
        x: 0,
        y: 365,
        fontSize: 34,
        color: PALETTE.ink,
      },
    );

    this.add(axes);
    this.play(
      new FadeIn(title, { runTime: 0.4 }),
      new FadeIn(distPlot, { runTime: 0.55 }),
      new FadeIn(formula, { runTime: 0.55 }),
    );

    this.timeline.sfx('tick', { at: this.time, gain: 0.22, seed: 301 });
    this.timeline.to(dxTracker, { value: 0.14 }, {
      at: this.time,
      duration: 2.4,
      ease: 'power3.inOut',
    });
    this.wait(2.8);
  }
}

export default defineScene(CalculusAndRiemannScene, {
  id: 'manim_tut_03_calculus_riemann',
  fps: 60,
});
