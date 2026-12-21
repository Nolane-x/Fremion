/**
 * Tutorial 06 — SvgMobject (Staggered Write), Reactive ConvexHull/Circumcircle/Incircle & BoxPlot/ViolinPlot
 *
 * Run in Browser Studio:
 *   node bin/fremion.js studio scenes/examples/manim/06-svg-geometry-and-stats.js
 * Visual QA audit:
 *   node bin/fremion.js audit scenes/examples/manim/06-svg-geometry-and-stats.js
 */

import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  Text,
  Dot,
  SvgMobject,
  Polygon,
  ConvexHull,
  Circumcircle,
  Incircle,
  bindCircumcircle,
  bindIncircle,
  BoxPlot,
  ViolinPlot,
  ValueTracker,
  FadeIn,
  Write,
} from '../../../src/index.js';

const COMPASS_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <circle cx="100" cy="100" r="82" fill="none" stroke="#60A5FA" stroke-width="4" />
  <polygon points="100,26 122,100 100,174 78,100" fill="none" stroke="#EAB308" stroke-width="3.5" />
  <line x1="26" y1="100" x2="174" y2="100" stroke="#F5F5F7" stroke-width="2.5" />
  <circle cx="100" cy="100" r="14" fill="#060608" stroke="#F5F5F7" stroke-width="3" />
</svg>
`;

export class SvgGeometryAndStatsScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.25;
    this.stage.radialGlow = 0.04;

    const title = new Title('06 · SVG Vector, Hình học Phản ứng & Thống kê', {
      id: 'tut06_title',
      y: -405,
      fontSize: 38,
    });

    // Left Zone: SvgMobject with staggered Write
    const emblem = new SvgMobject({
      id: 'tut06_svg',
      svg: COMPASS_SVG,
      width: 250,
      height: 250,
      x: -510,
      y: -15,
    });
    const svgLabel = new Text('SvgMobject · Write', {
      id: 'tut06_svg_label',
      x: -510,
      y: 170,
      fontSize: 22,
      color: PALETTE.inkMuted,
    });

    // Center Zone: Reactive ConvexHull + Circumcircle + Incircle
    const ptA = new Dot({ id: 'tut06_ptA', point: [-140, 95], radius: 7, color: PALETTE.inkPure, meta: { allowOverlap: true } });
    const ptB = new Dot({ id: 'tut06_ptB', point: [110, 105], radius: 7, color: PALETTE.inkPure, meta: { allowOverlap: true } });
    const ptC = new Dot({ id: 'tut06_ptC', point: [-25, -105], radius: 7, color: PALETTE.accentAmber, meta: { allowOverlap: true } });

    const cShift = new ValueTracker(-25, { name: 'cx' });
    this.timeline.registerTracker?.(cShift);
    ptC.addUpdater((node) => {
      node.x = cShift.value;
    }, { priority: 0 });

    const circum = new Circumcircle([-140, 95], [110, 105], [-25, -105], {
      id: 'tut06_circum',
      stroke: PALETTE.accentSlate,
      strokeWidth: 2.5,
      fillOpacity: 0,
      meta: { allowOverlap: true },
    });
    const incircle = new Incircle([-140, 95], [110, 105], [-25, -105], {
      id: 'tut06_incircle',
      stroke: PALETTE.accentAmber,
      strokeWidth: 2.2,
      fillOpacity: 0.1,
      fill: PALETTE.accentAmber,
      meta: { allowOverlap: true },
    });
    const tri = new Polygon([[-140, 95], [110, 105], [-25, -105]], {
      id: 'tut06_tri',
      stroke: PALETTE.inkPure,
      strokeWidth: 2.5,
      fillOpacity: 0,
      meta: { allowOverlap: true },
    });
    const hull = new ConvexHull([[-140, 95], [110, 105], [-25, -105], [-10, 20]], {
      id: 'tut06_hull',
      stroke: '#52525B',
      strokeWidth: 1.5,
      lineDash: [6, 5],
      fillOpacity: 0,
      meta: { allowOverlap: true },
    });

    bindCircumcircle(circum, ptA, ptB, ptC, { priority: 10 });
    bindIncircle(incircle, ptA, ptB, ptC, { priority: 10 });
    tri.addUpdater((node) => {
      node.setVertices([[ptA.x, ptA.y], [ptB.x, ptB.y], [ptC.x, ptC.y]]);
    }, { priority: 10 });
    hull.addUpdater((node) => {
      node.updateFromPoints([[ptA.x, ptA.y], [ptB.x, ptB.y], [ptC.x, ptC.y], [-10, 20]]);
    }, { priority: 10 });

    const geoLabel = new Text('Circumcircle · Incircle · ConvexHull', {
      id: 'tut06_geo_label',
      x: -15,
      y: 285,
      fontSize: 22,
      color: PALETTE.inkMuted,
    });

    // Right Zone: BoxPlot + ViolinPlot
    const sampleA = [-2.0, -1.2, -0.8, -0.4, -0.1, 0.2, 0.5, 0.8, 1.3, 2.7];
    const sampleB = [-1.4, -0.9, -0.5, 0.0, 0.3, 0.7, 1.0, 1.4, 1.8];

    const boxPlot = new BoxPlot({
      id: 'tut06_boxplot',
      series: [
        { label: 'A', values: sampleA, color: PALETTE.accentSlate },
        { label: 'B', values: sampleB, color: PALETTE.accentAmber },
      ],
      x: 475,
      y: -135,
      width: 410,
      height: 205,
      showOutliers: true,
      title: 'BoxPlot (IQR)',
      fontSize: 13,
    });

    const violinPlot = new ViolinPlot({
      id: 'tut06_violin',
      series: [
        { label: 'A', values: sampleA, color: PALETTE.accentSlate },
        { label: 'B', values: sampleB, color: PALETTE.accentAmber },
      ],
      x: 475,
      y: 165,
      width: 410,
      height: 205,
      title: 'ViolinPlot (KDE)',
      fontSize: 13,
    });

    this.add(hull, circum, incircle, tri, ptA, ptB, ptC);
    this.play(
      new FadeIn(title, { runTime: 0.4 }),
      new Write(emblem, { runTime: 1.15 }),
      new FadeIn(svgLabel, { runTime: 0.5 }),
      new FadeIn(geoLabel, { runTime: 0.5 }),
      new FadeIn(boxPlot, { runTime: 0.6 }),
      new FadeIn(violinPlot, { runTime: 0.6 }),
    );

    this.timeline.sfx('whoosh', { at: this.time, gain: 0.22, seed: 601 });
    this.timeline.to(cShift, { value: 45 }, {
      at: this.time,
      duration: 2.0,
      ease: 'sine.inOut',
    });
    this.wait(2.4);
  }
}

export default defineScene(SvgGeometryAndStatsScene, {
  id: 'manim_tut_06_svg_geo_stats',
  fps: 60,
});
