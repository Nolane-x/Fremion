import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PALETTE,
  Node,
  Group,
  Stage,
  Timeline,
  Axes,
  VectorPath,
  MathExpr,
  TextNode,
  RiemannGroup,
  linearGradient,
  FadeIn,
  LaggedStartMap,
  // W9-M5 Stats & Plots
  logGamma,
  erf,
  erfc,
  regularizedIncompleteGamma,
  regularizedIncompleteBeta,
  normalPdf,
  normalCdf,
  normalQuantile,
  studentTPdf,
  studentTCdf,
  studentTQuantile,
  chiSquarePdf,
  chiSquareCdf,
  chiSquareQuantile,
  exponentialPdf,
  exponentialCdf,
  exponentialQuantile,
  betaPdf,
  betaCdf,
  betaQuantile,
  uniformPdf,
  uniformCdf,
  uniformQuantile,
  binomialPmf,
  binomialCdf,
  binomialQuantile,
  poissonPmf,
  poissonCdf,
  poissonQuantile,
  DISTRIBUTION_NAMES,
  createDistribution,
  DistributionPlot,
  computeBoxStats,
  BoxPlot,
  ViolinPlot,
  // W9-M5 GeometryKit
  computeConvexHull,
  computeCircleLineIntersection,
  computeCircleCircleIntersection,
  reflectPoint,
  polygonSignedArea,
  Polygon,
  ConvexHull,
  Circumcircle,
  Incircle,
  bindMidpoint,
  bindPerpendicularFoot,
  bindCircumcircle,
  bindIncircle,
  bindLineIntersection,
  // W9-M5 Table & MathTable
  Table,
  MathTable,
} from '../src/index.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';

function approx(actual, expected, tol = 1e-9, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg ? msg + ': ' : ''}expected ${actual} to be within ${tol} of ${expected} (diff=${Math.abs(actual - expected)})`,
  );
}

// ============================================================================
// 1. Special Functions & 8 Exact Analytical Distributions
// ============================================================================

test('W9-M5: Special math functions (logGamma, erf, erfc, incompleteGamma, incompleteBeta) accuracy & validation', () => {
  // logGamma (< 1e-12)
  approx(logGamma(1), 0, 1e-13, 'logGamma(1)');
  approx(logGamma(2), 0, 1e-13, 'logGamma(2)');
  approx(logGamma(5), Math.log(24), 1e-12, 'logGamma(5)');
  approx(logGamma(0.5), 0.5 * Math.log(Math.PI), 1e-12, 'logGamma(0.5)');
  approx(logGamma(0.25), Math.log(3.6256099082219083), 1e-12, 'logGamma(0.25) reflection');
  // Large z Stirling check
  const lg100 = logGamma(100);
  approx(lg100, 359.1342053695754, 1e-10, 'logGamma(100)');
  assert.throws(() => logGamma(0), RangeError);
  assert.throws(() => logGamma(-2.5), RangeError);
  assert.throws(() => logGamma(NaN), RangeError);

  // erf & erfc (< 1e-12)
  assert.equal(erf(0), 0);
  assert.equal(erfc(0), 1);
  approx(erf(1), 0.8427007929497149, 1e-12, 'erf(1)');
  approx(erf(-1), -0.8427007929497149, 1e-12, 'erf(-1)');
  approx(erfc(3), 0.00002209049699858544, 1e-14, 'erfc(3)');
  approx(erfc(5), 1.537459794428035e-12, 1e-22, 'erfc(5) tail accuracy');
  approx(erf(0.3) + erfc(0.3), 1, 1e-14, 'erf + erfc === 1');
  assert.equal(erf(Infinity), 1);
  assert.equal(erf(-Infinity), -1);
  assert.equal(erfc(Infinity), 0);
  assert.throws(() => erf(NaN), RangeError);

  // regularizedIncompleteGamma (series & Lentz CF)
  assert.equal(regularizedIncompleteGamma(2, 0), 0);
  approx(regularizedIncompleteGamma(1, 1.5), 1 - Math.exp(-1.5), 1e-12, 'P(1, 1.5)');
  approx(regularizedIncompleteGamma(2, 0.5), 1 - 1.5 * Math.exp(-0.5), 1e-12, 'P(2, 0.5) series');
  approx(regularizedIncompleteGamma(2, 5.0), 1 - 6.0 * Math.exp(-5.0), 1e-12, 'P(2, 5.0) CF');
  assert.throws(() => regularizedIncompleteGamma(0, 1), RangeError);
  assert.throws(() => regularizedIncompleteGamma(2, -1), RangeError);

  // regularizedIncompleteBeta (symmetry + Lentz CF)
  assert.equal(regularizedIncompleteBeta(0, 2, 3), 0);
  assert.equal(regularizedIncompleteBeta(1, 2, 3), 1);
  approx(regularizedIncompleteBeta(0.37, 1, 1), 0.37, 1e-12, 'I_x(1,1)');
  approx(regularizedIncompleteBeta(0.4, 2, 1), 0.16, 1e-12, 'I_x(2,1)');
  approx(regularizedIncompleteBeta(0.3, 1, 3), 1 - Math.pow(0.7, 3), 1e-12, 'I_x(1,3)');
  approx(
    regularizedIncompleteBeta(0.75, 2.5, 4.2) + regularizedIncompleteBeta(0.25, 4.2, 2.5),
    1,
    1e-12,
    'Incomplete beta symmetry',
  );
  assert.throws(() => regularizedIncompleteBeta(-0.1, 2, 2), RangeError);
  assert.throws(() => regularizedIncompleteBeta(1.1, 2, 2), RangeError);
  assert.throws(() => regularizedIncompleteBeta(0.5, 0, 2), RangeError);
});

test('W9-M5: All 8 distributions (PDF/PMF, CDF, Quantile) & createDistribution factory', () => {
  assert.deepEqual([...DISTRIBUTION_NAMES], [
    'normal', 'studentT', 'chiSquare', 'exponential', 'beta', 'uniform', 'binomial', 'poisson',
  ]);

  // Normal
  approx(normalPdf(0), 1 / Math.sqrt(2 * Math.PI), 1e-13);
  approx(normalCdf(1.959963984540054), 0.975, 1e-11);
  approx(normalQuantile(0.975), 1.959963984540054, 1e-9);
  for (const p of [1e-6, 0.01, 0.25, 0.5, 0.75, 0.99, 1 - 1e-6]) {
    approx(normalCdf(normalQuantile(p, 10, 2.5), 10, 2.5), p, 1e-11, `normal roundtrip p=${p}`);
  }
  assert.equal(normalQuantile(0), -Infinity);
  assert.equal(normalQuantile(1), Infinity);

  // Student's t
  approx(studentTCdf(0, 5), 0.5, 1e-13);
  approx(studentTPdf(0, 1), 1 / Math.PI, 1e-12, 'Cauchy pdf(0)');
  approx(studentTQuantile(0.75, 1), 1.0, 1e-12, 'Cauchy Q(0.75)=1');
  for (const df of [1, 2, 5, 30]) {
    for (const p of [0.025, 0.2, 0.5, 0.8, 0.975]) {
      approx(studentTCdf(studentTQuantile(p, df), df), p, 1e-10, `studentT df=${df} p=${p}`);
    }
  }

  // Chi-Square
  approx(chiSquarePdf(2, 2), 0.5 * Math.exp(-1), 1e-12, 'chiSq(2) === exp(0.5)');
  approx(chiSquareCdf(3.841458820694124, 1), 0.95, 1e-9, 'chiSq(1) 95%');
  for (const df of [1, 2, 5, 18]) {
    for (const p of [0.05, 0.5, 0.95, 0.99]) {
      approx(chiSquareCdf(chiSquareQuantile(p, df), df), p, 1e-10, `chiSq df=${df} p=${p}`);
    }
  }

  // Exponential
  approx(exponentialPdf(0, 2), 2, 1e-13);
  approx(exponentialPdf(-1, 2), 0, 1e-13);
  approx(exponentialCdf(Math.log(2) / 2, 2), 0.5, 1e-12);
  approx(exponentialQuantile(0.5, 2), Math.log(2) / 2, 1e-12);

  // Beta
  approx(betaPdf(0.5, 2, 2), 1.5, 1e-12);
  for (const [a, b] of [[0.5, 0.5], [2, 5], [5, 2]]) {
    for (const p of [0.05, 0.5, 0.95]) {
      approx(betaCdf(betaQuantile(p, a, b), a, b), p, 1e-10, `beta(${a},${b}) p=${p}`);
    }
  }

  // Uniform
  approx(uniformPdf(2, -3, 7), 0.1, 1e-13);
  approx(uniformPdf(8, -3, 7), 0, 1e-13);
  approx(uniformCdf(2, -3, 7), 0.5, 1e-13);
  approx(uniformQuantile(0.75, -3, 7), 4.5, 1e-13);

  // Binomial (including large n log-gamma safety!)
  let binomSum = 0;
  for (let k = 0; k <= 12; k++) binomSum += binomialPmf(k, 12, 0.35);
  approx(binomSum, 1, 1e-12, 'binomial PMF sums to 1');
  approx(binomialCdf(4, 12, 0.35), [0, 1, 2, 3, 4].reduce((s, k) => s + binomialPmf(k, 12, 0.35), 0), 1e-12);
  // Large n = 5000 must stay finite and accurate
  const largePmf = binomialPmf(2000, 5000, 0.4);
  assert.ok(Number.isFinite(largePmf) && largePmf > 0.01 && largePmf < 0.02);
  const largeCdf = binomialCdf(2000, 5000, 0.4);
  assert.ok(largeCdf > 0.49 && largeCdf < 0.52);
  const qBin = binomialQuantile(0.5, 20, 0.5);
  assert.equal(qBin, 10);
  assert.equal(binomialPmf(0, 5, 0), 1);
  assert.equal(binomialPmf(5, 5, 1), 1);

  // Poisson (including large lambda safety!)
  approx(poissonPmf(0, 3), Math.exp(-3), 1e-13);
  approx(poissonCdf(3, 2.5), [0, 1, 2, 3].reduce((s, k) => s + poissonPmf(k, 2.5), 0), 1e-12);
  const largePois = poissonPmf(500, 500);
  assert.ok(Number.isFinite(largePois) && largePois > 0.015 && largePois < 0.02);
  const qPois = poissonQuantile(0.5, 4);
  assert.ok(poissonCdf(qPois, 4) >= 0.5 && poissonCdf(qPois - 1, 4) < 0.5);

  // createDistribution factory + metadata + strict validation
  const norm = createDistribution('normal', { mu: 5, sigma: 2 });
  assert.equal(norm.type, 'continuous');
  assert.equal(norm.mean, 5);
  assert.equal(norm.variance, 4);
  assert.equal(norm.stdDev, 2);
  assert.equal(norm.pmf, null);

  const bin = createDistribution('binomial', { n: 20, p: 0.25 });
  assert.equal(bin.type, 'discrete');
  assert.equal(bin.mean, 5);
  assert.equal(bin.variance, 3.75);
  assert.equal(bin.pdf, null);

  assert.throws(() => createDistribution('cauchy_unknown'), RangeError);
  assert.throws(() => createDistribution('normal', { sigma: 0 }), RangeError);
  assert.throws(() => createDistribution('studentT', { df: -1 }), RangeError);
  assert.throws(() => createDistribution('uniform', { a: 5, b: 5 }), RangeError);
  assert.throws(() => createDistribution('binomial', { n: 10, p: 1.5 }), RangeError);
  assert.throws(() => createDistribution('poisson', { lambda: 0 }), RangeError);
});

// ============================================================================
// 2. DistributionPlot, computeBoxStats, BoxPlot & ViolinPlot
// ============================================================================

test('W9-M5: DistributionPlot continuous/discrete, tail probabilities, revealProgress & copy isolation', () => {
  const plot = new DistributionPlot({
    distribution: 'normal',
    params: { mu: 0, sigma: 1 },
    title: 'Phân phối chuẩn tắc N(0, 1)',
    shadedRegions: [
      { from: 1.96, to: Infinity, color: PALETTE.accentAmber, opacity: 0.4, label: 'α/2' },
    ],
    markers: [{ x: 0, label: 'μ = 0' }],
    revealProgress: 0.5,
  });

  const rightTail = plot.getRegionProbability({ from: 1.959963984540054, to: Infinity });
  approx(rightTail, 0.025, 1e-9, 'Normal upper tail probability');
  const twoSided = plot.getRegionProbability({ from: -1, to: 1 });
  approx(twoSided, 0.6826894921370859, 1e-9, 'Normal 1-sigma probability');
  assert.throws(() => plot.getRegionProbability({ from: 2, to: 1 }), RangeError);

  const discPlot = new DistributionPlot({
    distribution: createDistribution('binomial', { n: 10, p: 0.5 }),
    mode: 'pmf',
    shadedRegions: [{ from: 7, to: 10, color: PALETTE.accentAmber }],
  });
  const discProb = discPlot.getRegionProbability({ from: 7, to: 10 });
  approx(discProb, (120 + 45 + 10 + 1) / 1024, 1e-12, 'Discrete tail P(7 <= X <= 10)');
  assert.ok(discPlot.axes.children.length >= 10);

  // Copy isolation & subclass preservation
  const cloned = plot.copy();
  assert.ok(cloned instanceof DistributionPlot);
  assert.notEqual(cloned, plot);
  assert.notEqual(cloned.axes, plot.axes);
  assert.equal(cloned.children.length, plot.children.length);
  assert.ok(cloned.children.length > 0, 'DistributionPlot.copy() must preserve rebuilt children');
  cloned.revealProgress = 1;
  assert.equal(plot.revealProgress, 0.5);

  // Validation
  assert.throws(() => new DistributionPlot({ distribution: 'binomial', params: { n: 5, p: 0.5 }, mode: 'pdf' }), RangeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', mode: 'pmf' }), RangeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', mode: 'invalid' }), RangeError);
});

test('W9-M5: computeBoxStats, BoxPlot (vertical/horizontal/notched) & ViolinPlot (reusing KDE)', () => {
  const data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 50];
  const st = computeBoxStats(data);
  assert.equal(st.n, 10);
  assert.equal(st.min, 1);
  assert.equal(st.max, 50);
  assert.equal(st.median, 5.5);
  approx(st.q1, 3.25, 1e-12);
  approx(st.q3, 7.75, 1e-12);
  approx(st.iqr, 4.5, 1e-12);
  approx(st.mean, 9.5, 1e-12);
  assert.equal(st.whiskerLow, 1);
  assert.equal(st.whiskerHigh, 9);
  assert.deepEqual(st.outliers, [50]);
  assert.ok(st.notchLow < st.median && st.notchHigh > st.median);

  assert.throws(() => computeBoxStats([]), RangeError);
  assert.throws(() => computeBoxStats([1, NaN, 3]), RangeError);
  assert.throws(() => computeBoxStats('not-an-array'), TypeError);

  const boxV = new BoxPlot({
    series: [
      { label: 'Nhóm A', values: data, color: PALETTE.accentSlate },
      { label: 'Nhóm B', values: [2, 4, 5, 5, 6, 7, 8, 9, 10], color: PALETTE.accentAmber },
    ],
    orientation: 'vertical',
    notched: true,
    showMean: true,
    showOutliers: true,
  });
  assert.equal(boxV.getSeriesStats(0).median, 5.5);
  const boxCopy = boxV.copy();
  assert.ok(boxCopy instanceof BoxPlot);
  assert.notEqual(boxCopy, boxV);
  assert.equal(boxCopy.children.length, boxV.children.length);
  assert.ok(boxCopy.children.length > 0, 'BoxPlot.copy() must preserve rebuilt children');

  const boxH = new BoxPlot({
    series: [{ label: 'Ngang', values: [10, 12, 14, 16, 18, 20] }],
    orientation: 'horizontal',
  });
  assert.ok(boxH.getLocalBounds().width > 0 && boxH.getLocalBounds().height > 0);
  assert.throws(() => new BoxPlot({ series: [{ label: 'X', values: [1, 2] }], orientation: 'diagonal' }), RangeError);

  const violin = new ViolinPlot({
    series: [
      { label: 'Phân bố A', values: [-2, -1.5, -1, -0.5, 0, 0.2, 0.5, 1, 1.5, 2], color: PALETTE.accentSlate },
      { label: 'Phân bố B', values: [-1, -0.8, -0.7, 0.8, 0.9, 1.1, 1.2], color: PALETTE.accentAmber },
    ],
    orientation: 'vertical',
    samples: 48,
    showBox: true,
    showMedian: true,
  });
  const kde0 = violin.getSeriesKde(0);
  assert.equal(kde0.xs.length, 48);
  assert.ok(kde0.maxDensity > 0 && kde0.bandwidth > 0);
  const vCopy = violin.copy();
  assert.ok(vCopy instanceof ViolinPlot);
  assert.notEqual(vCopy, violin);
  assert.equal(vCopy.children.length, violin.children.length);
  assert.ok(vCopy.children.length > 0, 'ViolinPlot.copy() must preserve rebuilt children');

  assert.throws(() => new ViolinPlot({ series: [{ values: [1, 2, 3] }], samples: 8 }), RangeError);
  assert.throws(() => new ViolinPlot({ series: [{ values: [1, 2, 3] }], bandwidth: -1 }), RangeError);
});

// ============================================================================
// 3. Axes.getArea (Zero Bowties) & Axes.getRiemannRectangles
// ============================================================================

test('W9-M5: Axes.getArea handles crossing curves without bowties + exact Simpson integral & copy()', () => {
  const axes = new Axes({
    width: 800,
    height: 400,
    xRange: [0, Math.PI * 2, Math.PI / 2],
    yRange: [-1.5, 1.5, 0.5],
  });
  const sinCurve = axes.plot((x) => Math.sin(x), { xRange: [0, Math.PI * 2] });
  const cosCurve = axes.plot((x) => Math.cos(x), { xRange: [0, Math.PI * 2] });
  assert.equal(typeof sinCurve._fn, 'function');
  assert.deepEqual(sinCurve._xRange, [0, Math.PI * 2]);

  // Single curve under sin(x) on [0, pi]
  const areaSingle = axes.getArea(sinCurve, { xRange: [0, Math.PI], samples: 120 });
  approx(areaSingle.getExactArea().signed, 2.0, 1e-5, 'Integral sin(x) [0, pi]');
  approx(areaSingle.getExactArea().unsigned, 2.0, 1e-5);
  const areaCopy = areaSingle.copy();
  approx(areaCopy.getExactArea().signed, 2.0, 1e-5, 'copy() preserves getExactArea');

  // Crossing curves sin(x) vs cos(x) on [0, 2*pi] (crosses at pi/4 and 5*pi/4 -> 3 sub-intervals)
  const crossing = axes.getArea(sinCurve, {
    boundedGraph: cosCurve,
    xRange: [0, Math.PI * 2],
    samples: 160,
    splitSignColors: [PALETTE.accentAmber, PALETTE.accentSlate],
  });
  assert.ok(crossing instanceof Group);
  assert.equal(crossing.children.length, 2);
  approx(crossing.getExactArea().signed, 0, 1e-5, 'Signed integral sin - cos on [0, 2pi] === 0');
  approx(crossing.getExactArea().unsigned, 4 * Math.SQRT2, 1e-3, 'Unsigned area |sin - cos| on [0, 2pi] === 4*sqrt(2)');

  // Verify zero bowtie artifacts: each closed subpath polygon must have consistent non-zero signed area
  for (const childPath of crossing.children) {
    const breaks = childPath.subpathBreaks;
    assert.ok(breaks.length >= 1);
    for (let b = 0; b < breaks.length; b++) {
      const start = breaks[b];
      const end = b + 1 < breaks.length ? breaks[b + 1] : childPath.segments.length;
      const ring = [];
      for (let s = start; s < end; s++) ring.push(childPath.segments[s][0]);
      assert.ok(Math.abs(polygonSignedArea(ring)) > 1, 'Each crossing sub-polygon must have non-degenerate area');
    }
  }

  assert.throws(() => axes.getArea('not-a-curve'), TypeError);
  assert.throws(() => axes.getArea(sinCurve, { xRange: [3, 1] }), RangeError);
  assert.throws(() => axes.getArea(sinCurve, { splitSignColors: ['#fff'] }), RangeError);
});

test('W9-M5: Axes.getRiemannRectangles supports dx, sample types, gradient colors, boundedGraph & LaggedStartMap', () => {
  const axes = new Axes({
    width: 640,
    height: 360,
    xRange: [0, 4, 1],
    yRange: [0, 16, 4],
  });
  const sqCurve = axes.plot((x) => x * x, { xRange: [0, 4] });

  const rMid = axes.getRiemannRectangles(sqCurve, {
    xRange: [0, 4],
    dx: 0.5,
    inputSampleType: 'midpoint',
    colors: ['#60A5FA', '#EAB308'],
  });
  assert.ok(rMid instanceof RiemannGroup);
  assert.equal(rMid.children.length, 8);
  // Midpoint sum of x^2 on [0,4] with dx=0.5: sum_{k=0..7} 0.5 * (0.25 + 0.5*k)^2 = 21.25
  approx(rMid.getRiemannSum(), 21.25, 1e-10, 'Midpoint Riemann sum');
  assert.equal(rMid.children[0].fill, '#60a5fa');
  assert.equal(rMid.children[7].fill, '#eab308');
  assert.notEqual(rMid.children[3].fill, rMid.children[0].fill);

  // GradientDescriptor + boundedGraph support
  const grad = linearGradient({
    stops: [
      { offset: 0, color: '#60A5FA' },
      { offset: 1, color: '#EAB308' },
    ],
  });
  const rBounded = axes.getRiemannRectangles((x) => x * x, {
    xRange: [0, 2],
    count: 4,
    inputSampleType: 'right',
    boundedGraph: (x) => x,
    colors: grad,
  });
  assert.equal(rBounded.children.length, 4);
  // Right sum of (x^2 - x) at x=0.5,1,1.5,2 with dx=0.5 -> 0.5 * (-0.25 + 0 + 0.75 + 2) = 1.25
  approx(rBounded.getRiemannSum(), 1.25, 1e-10, 'Bounded right Riemann sum');

  // Animatable via LaggedStartMap
  const anim = new LaggedStartMap(FadeIn, rMid, { runTime: 1.0, lagRatio: 0.1 });
  assert.ok(anim);

  assert.throws(() => axes.getRiemannRectangles(sqCurve, { dx: 0 }), RangeError);
  assert.throws(() => axes.getRiemannRectangles(sqCurve, { dx: -0.5 }), RangeError);
  assert.throws(() => axes.getRiemannRectangles(sqCurve, { inputSampleType: 'top' }), RangeError);
});

// ============================================================================
// 4. Extended GeometryKit Solvers, Mobjects & Seek-Invariant Updaters
// ============================================================================

test('W9-M5: GeometryKit pure solvers (convex hull, circle intersections, reflectPoint)', () => {
  // Convex hull with interior points, collinear edge points, and duplicates
  const hull = computeConvexHull([
    [0, 0], [50, 0], [100, 0], [100, 100], [50, 100], [0, 100],
    [50, 50], [20, 40], [100, 0], [0, 0],
  ]);
  assert.equal(hull.length, 4);
  assert.ok(polygonSignedArea(hull) > 0, 'Hull must be CCW');
  approx(polygonSignedArea(hull), 10000, 1e-9);
  assert.throws(() => computeConvexHull([[0, 0], [1, 1], [2, 2]]), RangeError);
  assert.throws(() => computeConvexHull([[0, 0], [1, 0]]), RangeError);

  // Circle-line intersection: miss (0), tangent (1), secant (2), segmentOnly
  const c = { cx: 0, cy: 0, r: 10 };
  assert.deepEqual(computeCircleLineIntersection(c, [-20, 15], [20, 15]), []);
  const tan = computeCircleLineIntersection({ center: [0, 0], radius: 10 }, [-20, 10], [20, 10]);
  assert.equal(tan.length, 1);
  approx(tan[0].x, 0, 1e-9);
  approx(tan[0].y, 10, 1e-9);
  const sec = computeCircleLineIntersection(c, [-20, 0], [20, 0]);
  assert.equal(sec.length, 2);
  approx(sec[0].x, -10, 1e-9);
  approx(sec[1].x, 10, 1e-9);
  const seg = computeCircleLineIntersection(c, [0, 0], [20, 0], { segmentOnly: true });
  assert.equal(seg.length, 1);
  approx(seg[0].x, 10, 1e-9);
  assert.throws(() => computeCircleLineIntersection({ cx: 0, cy: 0, r: 0 }, [0, 0], [1, 0]), RangeError);
  assert.throws(() => computeCircleLineIntersection(c, [1, 1], [1, 1]), RangeError);

  // Circle-circle intersection: disjoint, tangent, 2-point symmetric, identical throws
  assert.deepEqual(computeCircleCircleIntersection({ cx: 0, cy: 0, r: 5 }, { cx: 20, cy: 0, r: 5 }), []);
  const extTan = computeCircleCircleIntersection({ cx: 0, cy: 0, r: 5 }, { cx: 10, cy: 0, r: 5 });
  assert.equal(extTan.length, 1);
  approx(extTan[0].x, 5, 1e-9);
  approx(extTan[0].y, 0, 1e-9);
  const twoAB = computeCircleCircleIntersection({ cx: 0, cy: 0, r: 5 }, { cx: 6, cy: 0, r: 5 });
  const twoBA = computeCircleCircleIntersection({ cx: 6, cy: 0, r: 5 }, { cx: 0, cy: 0, r: 5 });
  assert.equal(twoAB.length, 2);
  assert.deepEqual(twoAB, twoBA, 'Deterministic ordering invariant under argument swap');
  approx(twoAB[0].x, 3, 1e-9);
  approx(twoAB[0].y, -4, 1e-9);
  approx(twoAB[1].y, 4, 1e-9);
  assert.throws(() => computeCircleCircleIntersection({ cx: 1, cy: 2, r: 5 }, { cx: 1, cy: 2, r: 5 }), RangeError);

  // reflectPoint across point, axis, and arbitrary line
  assert.deepEqual(reflectPoint([3, 4], [1, 1]), { x: -1, y: -2 });
  assert.deepEqual(reflectPoint([3, 4], 'x'), { x: 3, y: -4 });
  const refDiag = reflectPoint([3, 1], [0, 0], [10, 10]);
  approx(refDiag.x, 1, 1e-12);
  approx(refDiag.y, 3, 1e-12);
  assert.throws(() => reflectPoint([1, 2], [5, 5], [5, 5]), RangeError);
});

test('W9-M5: Polygon, ConvexHull, Circumcircle, Incircle preserve subclass identity in copy()', () => {
  const poly = new Polygon([[0, 0], [100, 0], [100, 60], [0, 60]]);
  approx(poly.getArea(), 6000, 1e-9);
  approx(poly.getPerimeter(), 320, 1e-9);
  approx(poly.getCentroid().x, 50, 1e-9);
  approx(poly.getCentroid().y, 30, 1e-9);
  assert.equal(poly.isConvex(), true);
  const polyCopy = poly.copy();
  assert.ok(polyCopy instanceof Polygon);
  assert.notEqual(polyCopy, poly);

  const concave = new Polygon([[0, 0], [100, 0], [50, 20], [100, 100], [0, 100]]);
  assert.equal(concave.isConvex(), false);

  const n1 = new Node({ x: 0, y: 0 });
  const n2 = new Node({ x: 100, y: 0 });
  const n3 = new Node({ x: 50, y: 80 });
  const n4 = new Node({ x: 50, y: 30 });
  const hullMob = new ConvexHull([n1, n2, n3, n4]);
  assert.equal(hullMob.getVertices().length, 3);
  const hullCopy = hullMob.copy();
  assert.ok(hullCopy instanceof ConvexHull && hullCopy instanceof Polygon);

  // 3-4-5 right triangle: circumradius = 25, inradius = 10
  const cc = new Circumcircle([0, 0], [60, 0], [0, 80]);
  approx(cc.radius, 50, 1e-9);
  approx(cc.getCenterPoint().x, 30, 1e-9);
  approx(cc.getCenterPoint().y, 40, 1e-9);
  const ccCopy = cc.copy();
  assert.ok(ccCopy instanceof Circumcircle);

  const ic = new Incircle([0, 0], [60, 0], [0, 80]);
  approx(ic.radius, 20, 1e-9);
  approx(ic.getCenterPoint().x, 20, 1e-9);
  approx(ic.getCenterPoint().y, 20, 1e-9);
  const icCopy = ic.copy();
  assert.ok(icCopy instanceof Incircle);

  assert.throws(() => new Circumcircle([0, 0], [10, 0], [20, 0]), RangeError);
  assert.throws(() => new Incircle([0, 0], [10, 0], [20, 0]), RangeError);
});

test('W9-M5: All 5 declarative geometry updaters are 100% seek-invariant across degenerate frames', () => {
  const stage = new Stage({ grainOpacity: 0 });
  const tl = new Timeline({ fps: 60, duration: 2 });
  tl.registerRoot(stage.root);

  const a = new Node({ id: 'ptA', x: -100, y: 0 });
  const b = new Node({ id: 'ptB', x: 100, y: 0 });
  const c = new Node({ id: 'ptC', x: 0, y: -100 });
  const d = new Node({ id: 'ptD', x: 0, y: 100 });

  const mid = new Node({ id: 'mid_ab' });
  const foot = new Node({ id: 'foot_c' });
  const cc = new Circumcircle([-100, 0], [100, 0], [0, -100], { id: 'dyn_cc' });
  const ic = new Incircle([-100, 0], [100, 0], [0, -100], { id: 'dyn_ic' });
  const ix = new Node({ id: 'ix_ab_cd' });

  stage.add(a, b, c, d, mid, foot, cc, ic, ix);

  const hMid = bindMidpoint(mid, a, b);
  const hFoot = bindPerpendicularFoot(foot, c, a, b);
  const hCc = bindCircumcircle(cc, a, b, c);
  const hIc = bindIncircle(ic, a, b, c);
  const hIx = bindLineIntersection(ix, a, b, c, d);

  // Move C linearly from y = -100 -> y = +100 over 2s: at frame 60 (t=1.0), y=0 => collinear with A,B!
  // Also rotate D so line CD becomes parallel to AB at frame 60
  tl.to(c, { x: 40, y: 100 }, { at: 0, duration: 2, ease: 'linear' });
  tl.to(d, { x: 120, y: 0 }, { at: 0, duration: 1, ease: 'linear' });
  tl.to(d, { x: 40, y: 120 }, { at: 1, duration: 1, ease: 'linear' });
  tl.bake();

  const sampleState = (frame) => {
    tl.evaluateFrame(frame);
    return {
      mid: { x: mid.x, y: mid.y },
      foot: { x: foot.x, y: foot.y, visible: foot.visible },
      cc: { r: cc.radius, cx: cc.center.x, cy: cc.center.y, visible: cc.visible },
      ic: { r: ic.radius, visible: ic.visible },
      ix: { x: ix.x, y: ix.y, visible: ix.visible },
    };
  };

  const s0 = sampleState(0);
  assert.equal(s0.mid.x, 0);
  assert.equal(s0.foot.x, 0);
  assert.equal(s0.foot.y, 0);
  assert.equal(s0.cc.visible, true);
  approx(s0.cc.r, 100, 1e-6);
  assert.equal(s0.ix.visible, true);

  // Degenerate frame 60: C is at (20, 0), collinear with A(-100,0) and B(100,0); CD is horizontal parallel to AB
  const s60 = sampleState(60);
  assert.equal(s60.cc.visible, false, 'Circumcircle must hide gracefully when collinear');
  assert.equal(s60.ic.visible, false, 'Incircle must hide gracefully when collinear');
  assert.equal(s60.ix.visible, false, 'Line intersection must hide gracefully when parallel');

  // Non-degenerate frame 120: visibility MUST be restored!
  const s120 = sampleState(120);
  assert.equal(s120.cc.visible, true, 'Circumcircle visibility restored after degenerate frame');
  assert.equal(s120.ic.visible, true, 'Incircle visibility restored after degenerate frame');
  assert.equal(s120.ix.visible, true, 'Line intersection visibility restored after parallel frame');

  // Chaos seek back to 0 -> 120 -> 60 -> 0 -> 120 must be bit-identical
  assert.deepEqual(sampleState(0), s0);
  assert.deepEqual(sampleState(120), s120);
  assert.deepEqual(sampleState(60), s60);
  assert.deepEqual(sampleState(0), s0);

  // stop() cleanly unregisters all 5 updaters
  hMid.stop();
  hFoot.stop();
  hCc.stop();
  hIc.stop();
  hIx.stop();
  assert.equal(mid._updaters.length, 0);
  assert.equal(cc._updaters.length, 0);
});

// ============================================================================
// 5. Table Enhancements & True KaTeX MathTable
// ============================================================================

test('W9-M5: Table enhancements (colAligns, getCell/getHeaderCell/getRow/getCol, clearHighlight, copy)', () => {
  const tbl = new Table({
    headers: ['Biến', 'Giá trị', 'Ghi chú'],
    rows: [
      ['x', '1.96', 'Ngưỡng 95%'],
      ['p', '0.025', 'Đuôi phải'],
    ],
    colAligns: ['left', 'right', 'center'],
    includeOuterLines: true,
    includeVerticalLines: true,
  });

  const c01 = tbl.getCell(0, 1);
  assert.equal(c01.value, '1.96');
  assert.ok(c01.width > 0 && c01.height === tbl.rowHeight);
  c01.highlight(PALETTE.accentAmber);
  assert.ok(tbl.highlightCells['0,1']);
  c01.clearHighlight();
  assert.equal(tbl.highlightCells['0,1'], undefined);

  const hdr = tbl.getHeaderCell(0);
  assert.equal(hdr.value, 'Biến');
  assert.equal(hdr.height, tbl.headerHeight);

  const row1 = tbl.getRow(1);
  assert.equal(row1.cells.length, 3);
  row1.highlight(PALETTE.accentSlate);
  assert.ok(tbl.highlightCells['1,0'] && tbl.highlightCells['1,2']);
  tbl.clearHighlight();
  assert.deepEqual(tbl.highlightCells, {});

  const col1 = tbl.getCol(1);
  assert.equal(col1.cells.length, 2);
  assert.equal(col1.header.value, 'Giá trị');

  const copy = tbl.copy();
  assert.ok(copy instanceof Table);
  assert.deepEqual(copy.colAligns, ['left', 'right', 'center']);
  assert.equal(copy.includeOuterLines, true);
  copy.highlightCell(0, 0, PALETTE.accentAmber);
  assert.equal(tbl.highlightCells['0,0'], undefined);

  assert.throws(() => new Table({ colAligns: ['justify'] }), RangeError);
  assert.throws(() => tbl.getCell(5, 0), RangeError);
  assert.throws(() => tbl.getCell(0, -1), RangeError);
  assert.throws(() => tbl.getHeaderCell(9), RangeError);
});

test('W9-M5: MathTable mounts real MathExpr & TextNode cells, enforces bounds & isolates copy() htmlIds', () => {
  const mt = new MathTable({
    headers: [{ text: 'Phân phối' }, 'f(x)', '\\mathbb{E}[X]'],
    rows: [
      [{ text: 'Chuẩn' }, '\\htmlId{norm_pdf}{\\frac{1}{\\sqrt{2\\pi}}e^{-x^2/2}}', '\\mu'],
      [{ text: 'Mũ' }, '\\lambda e^{-\\lambda x}', '\\frac{1}{\\lambda}'],
    ],
    colAligns: ['left', 'center', 'center'],
    includeOuterLines: true,
    includeVerticalLines: true,
  });

  const entries = mt.getEntries();
  assert.equal(entries.length, 9);
  assert.ok(mt.getHeaderCell(0).node instanceof TextNode);
  assert.ok(mt.getHeaderCell(1).node instanceof MathExpr);
  assert.ok(mt.getCell(0, 1).node instanceof MathExpr);
  assert.ok(mt.getCell(1, 2).node instanceof MathExpr);
  assert.ok(mt.getLocalBounds().width > 300 && mt.getLocalBounds().height > 150);

  mt.highlightCell(0, 1, PALETTE.accentAmber);
  assert.ok(mt.highlightCells['0,1']);
  mt.clearHighlight(0, 1);
  assert.equal(mt.highlightCells['0,1'], undefined);

  const row0 = mt.getRow(0);
  assert.equal(row0.nodes.length, 3);
  const col2 = mt.getCol(2);
  assert.equal(col2.nodes.length, 3);

  // Copy isolation & scoped \htmlId (zero duplicate DOM IDs!)
  const stage = new Stage({ grainOpacity: 0 });
  const mtCopy = mt.copy();
  assert.ok(mtCopy instanceof MathTable);
  assert.equal(mtCopy.children.length, mt.children.length);
  assert.ok(mtCopy.children.length === 9, 'MathTable.copy() must preserve all mounted cell children');
  stage.add(mt, mtCopy);

  const origExpr = mt.getCell(0, 1).node;
  const copyExpr = mtCopy.getCell(0, 1).node;
  assert.notEqual(origExpr, copyExpr);
  assert.notEqual(origExpr.id, copyExpr.id);
  assert.notEqual(origExpr.latex, copyExpr.latex, 'Copied MathExpr must scope \\htmlId to avoid duplicate DOM IDs');
  assert.ok(copyExpr.latex.includes('fm_tok_'), `Expected scoped htmlId in copied latex, got: ${copyExpr.latex}`);

  assert.throws(() => new MathTable({ colAligns: ['middle'] }), RangeError);
  assert.throws(() => mt.getCell(2, 0), RangeError);
  assert.throws(() => mt.getHeaderCell(3), RangeError);
  assert.throws(() => mt.highlightCell(-1, 0), RangeError);
});

// ============================================================================
// 6. Hostile Line-by-Line QA Regressions (HIGH-1..6, MEDIUM-1..10, LOW-1..5 + Discrete CDF Step)
// ============================================================================

test('W9-M5 QA [HIGH-1, MEDIUM-5, MEDIUM-9]: Axes.getArea poles/NaN-holes, copy overrides, transparent gradient & strict validation', () => {
  const axes = new Axes({
    width: 800,
    height: 400,
    xRange: [-2, 2, 1],
    yRange: [-5, 5, 1],
  });

  // HIGH-1a: Pole 1/(x - 0.001) must NOT create vertical bowtie wall or ±1e11 bogus integral
  const poleArea = axes.getArea((x) => 1 / (x - 0.001), {
    xRange: [-2, 2],
    samples: 128,
    splitSignColors: [PALETTE.accentAmber, PALETTE.accentSlate],
  });
  const poleExact = poleArea.getExactArea();
  assert.ok(Number.isFinite(poleExact.signed) && Math.abs(poleExact.signed) < 50, `Expected bounded signed area across pole, got ${poleExact.signed}`);
  assert.ok(Number.isFinite(poleExact.unsigned) && poleExact.unsigned < 50, `Expected bounded unsigned area across pole, got ${poleExact.unsigned}`);
  assert.equal(poleArea.children.length, 2);
  for (const child of poleArea.children) {
    for (const seg of child.segments) {
      for (const pt of seg) {
        assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y), 'Pole area points must all be finite');
      }
    }
  }

  // HIGH-1b: NaN hole separating opposite signs must NOT poison cleanPts[0] or erase positive interval
  const holeFn = (x) => (Math.abs(x) < 0.05 ? NaN : (x > 0 ? 1 : -1));
  const holeArea = axes.getArea(holeFn, {
    xRange: [-1, 1],
    samples: 20, // straddles (-0.1, +0.1) so midpoint x=0 evaluates to NaN!
    splitSignColors: [PALETTE.accentAmber, PALETTE.accentSlate],
  });
  assert.equal(holeArea.children.length, 2, 'Both positive and negative intervals around NaN hole must survive');
  assert.ok(holeArea.children[0].segments.length >= 3, 'Positive interval must not be erased by NaN midpoint');
  assert.ok(holeArea.children[1].segments.length >= 3, 'Negative interval must remain intact');
  approx(holeArea.getExactArea().signed, 0, 1e-6);
  assert.ok(holeArea.getExactArea().unsigned > 1.5, `Expected unsigned area ~1.8, got ${holeArea.getExactArea().unsigned}`);

  // HIGH-1c: Step discontinuity separating opposite signs must not bisect bogus root
  const stepArea = axes.getArea((x) => (x < 0 ? -1 : 1), {
    xRange: [-1, 1],
    samples: 21, // odd count straddles 0 with d0=-1, d1=+1
    splitSignColors: [PALETTE.accentAmber, PALETTE.accentSlate],
  });
  assert.equal(stepArea.children.length, 2);
  assert.ok(stepArea.children[0].segments.length >= 3 && stepArea.children[1].segments.length >= 3);

  // HIGH-1d: Even-order pole & same-sign NaN hole centered symmetrically between grid samples (linear & log yScale)
  const evenPoleArea = axes.getArea((x) => 1 / Math.pow(x - 0.0156250001, 2), { xRange: [-2, 2], samples: 128 });
  const evenPoleExact = evenPoleArea.getExactArea();
  assert.ok(Number.isFinite(evenPoleExact.signed) && Math.abs(evenPoleExact.signed) < 500, `Even-order pole must stay bounded, got ${evenPoleExact.signed}`);
  const sameSignHoleArea = axes.getArea((x) => (Math.abs(x - 0.015625) < 0.01 ? NaN : 1), { xRange: [-2, 2], samples: 128 });
  assert.equal(sameSignHoleArea.subpathBreaks.length, 2, 'Same-sign NaN hole centered between samples must split into 2 subpaths');
  const logAxes = new Axes({ width: 600, height: 320, xRange: [-2, 2, 1], yRange: [0.01, 100], yScale: 'log' });
  const logPoleExact = logAxes.getArea((x) => 1 / Math.pow(x - 0.0156250001, 2), { xRange: [-2, 2], samples: 128 }).getExactArea();
  assert.ok(Number.isFinite(logPoleExact.signed) && Math.abs(logPoleExact.signed) < 500, `Log-scale even-order pole must stay bounded, got ${logPoleExact.signed}`);

  // MEDIUM-5: splitSignColors getArea().copy(opts) and RiemannGroup.copy(opts) forward transform/style overrides
  const areaClone = holeArea.copy({ x: 80, y: -35, scaleX: 1.25, opacity: 0.4, visible: false });
  assert.equal(areaClone.x, 80);
  assert.equal(areaClone.y, -35);
  assert.equal(areaClone.scaleX, 1.25);
  assert.equal(areaClone.opacity, 0.4);
  assert.equal(areaClone.visible, false);
  assert.equal(areaClone.children.length, holeArea.children.length);
  approx(areaClone.getExactArea().unsigned, holeArea.getExactArea().unsigned, 1e-9);

  // MEDIUM-9: 'transparent' stop in linearGradient works in getRiemannRectangles
  const transGrad = linearGradient({
    stops: [
      { offset: 0, color: 'transparent' },
      { offset: 1, color: '#EAB308' },
    ],
  });
  const riemann = axes.getRiemannRectangles((x) => x * x, {
    xRange: [0, 2],
    count: 4,
    widthScaleFactor: 0.85,
    colors: transGrad,
  });
  assert.equal(riemann.children.length, 4);
  assert.equal(riemann.children[0].fill, 'rgba(0, 0, 0, 0)');
  const rCopy = riemann.copy({ x: 45, y: 20, scaleY: 0.75, opacity: 0.6, visible: false });
  assert.ok(rCopy instanceof RiemannGroup);
  assert.equal(rCopy.x, 45);
  assert.equal(rCopy.y, 20);
  assert.equal(rCopy.scaleY, 0.75);
  assert.equal(rCopy.opacity, 0.6);
  assert.equal(rCopy.visible, false);
  approx(rCopy.getRiemannSum(), riemann.getRiemannSum(), 1e-12);

  // MEDIUM-5 & MEDIUM-9 validation
  assert.throws(() => axes.getRiemannRectangles((x) => x, { widthScaleFactor: 1.2 }), RangeError);
  assert.throws(() => axes.getRiemannRectangles((x) => x, { widthScaleFactor: 0 }), RangeError);
  assert.throws(() => axes.getRiemannRectangles((x) => x, { fillOpacity: -0.1 }), RangeError);
  assert.throws(() => axes.getRiemannRectangles((x) => x, { fillOpacity: 1.5 }), RangeError);
  assert.throws(() => axes.getRiemannRectangles((x) => x, { fillOpacity: NaN }), RangeError);
  assert.throws(() => axes.getRiemannRectangles((x) => x, { strokeWidth: -1 }), RangeError);
  assert.throws(() => axes.getArea((x) => x, { fillOpacity: -0.2 }), RangeError);
  assert.throws(() => axes.getArea((x) => x, { fillOpacity: 2 }), RangeError);
  assert.throws(() => axes.getArea((x) => x, { fillOpacity: NaN }), RangeError);
  assert.throws(() => axes.getArea((x) => x, { strokeWidth: -0.5 }), RangeError);
});

test('W9-M5 QA [HIGH-5, MEDIUM-8, LOW-1, LOW-4]: Special math & distribution numerical precision under extreme inputs', () => {
  // HIGH-5: poissonCdf avoids 1 - (1 - q) catastrophic cancellation in left tail
  const pCdf = poissonCdf(300, 500);
  const pPmf = poissonPmf(300, 500);
  assert.ok(pPmf > 0 && Number.isFinite(pPmf));
  assert.ok(pCdf > 0 && pCdf >= pPmf, `Expected poissonCdf(300, 500) >= poissonPmf(300, 500), got cdf=${pCdf}, pmf=${pPmf}`);
  let directSum = 0;
  for (let k = 0; k <= 300; k++) directSum += poissonPmf(k, 500);
  assert.ok(Math.abs(pCdf - directSum) / directSum < 1e-11, `Expected relative error < 1e-11, got cdf=${pCdf} vs sum=${directSum}`);

  // MEDIUM-8: betaQuantile(p, 1, beta) preserves full precision at tiny p
  const qBeta = betaQuantile(1e-12, 1, 5);
  const expectedBeta = -Math.expm1(Math.log1p(-1e-12) / 5);
  approx(qBeta, expectedBeta, 1e-26, 'betaQuantile(1e-12, 1, 5)');
  assert.ok(Math.abs(qBeta / 2e-13 - 1) < 1e-11, `Expected ~2e-13, got ${qBeta}`);

  // LOW-1: logGamma(1e-310) stays finite without Math.PI / sin(pi*z) overflow
  const lgTiny = logGamma(1e-310);
  assert.ok(Number.isFinite(lgTiny), `logGamma(1e-310) must be finite, got ${lgTiny}`);
  approx(lgTiny, -Math.log(1e-310), 1e-9, 'logGamma(1e-310) ~ -ln(z)');

  // LOW-4: studentTQuantile(p, 2) preserves full precision at tiny p
  const qT2 = studentTQuantile(1e-12, 2);
  const exactT2 = (Math.SQRT2 * (2e-12 - 1)) / (2 * Math.sqrt(1e-12 * (1 - 1e-12)));
  assert.ok(Number.isFinite(qT2));
  assert.ok(Math.abs(qT2 / exactT2 - 1) < 1e-13, `studentTQuantile(1e-12, 2) precision: got ${qT2}, expected ${exactT2}`);
});

test('W9-M5 QA [HIGH-2, MEDIUM-2, MEDIUM-10, LOW-2, Discrete CDF Step]: DistributionPlot, BoxPlot & ViolinPlot hardening', () => {
  // HIGH-2: revealProgress getter/setter immediately syncs children without render(), sanitizes NaN, and passes Pass-1 momentum
  const extAxes = new Axes({ width: 500, height: 280, xRange: [-3, 3, 1], yRange: [0, 0.5, 0.1] });
  const dpExt = new DistributionPlot({
    distribution: 'normal',
    axes: extAxes,
    revealProgress: 0,
  });
  // MEDIUM-2: adopted external axes ranges
  assert.deepEqual(dpExt.xRange, [-3, 3, 1]);
  assert.deepEqual(dpExt.yRange, [0, 0.5, 0.1]);
  assert.equal(dpExt._curveNode.drawProgress, 0);

  dpExt.revealProgress = 0.4;
  assert.equal(dpExt._curveNode.drawProgress, 0.4, 'DistributionPlot revealProgress setter must sync immediately without render()');
  dpExt.revealProgress = NaN;
  assert.equal(dpExt.revealProgress, 1, 'NaN revealProgress must sanitize to 1');
  assert.equal(dpExt._curveNode.drawProgress, 1);
  dpExt.revealProgress = -0.5;
  assert.equal(dpExt.revealProgress, 0);
  dpExt.revealProgress = 2.5;
  assert.equal(dpExt.revealProgress, 1);

  // External-Axes render-order invariance & Pass-1 visual-momentum via Timeline.evaluateFrame (no render() called!)
  const stage = new Stage({ grainOpacity: 0 });
  const tl = new Timeline({ fps: 60, duration: 10 });
  stage.add(extAxes, dpExt);
  tl.registerRoot(stage.root);
  dpExt.revealProgress = 0;
  tl.to(dpExt, { revealProgress: 1 }, { at: 0, duration: 9, ease: 'linear' });
  tl.bake();
  tl.evaluateFrame(270);
  approx(dpExt._curveNode.drawProgress, 0.5, 1e-6, 'External-Axes curve synced immediately on Timeline.evaluateFrame');
  const auditRes = auditSceneGeometry(stage, tl, [0, 120, 240, 360, 480, 540]);
  const momentumViolations = auditRes.violations.filter((v) => v.rule === 'visual-momentum');
  assert.equal(momentumViolations.length, 0, '9s animated revealProgress must satisfy Pass-1 visual-momentum without render()');

  const bp = new BoxPlot({ values: [1, 2, 3, 4, 5], revealProgress: 0 });
  assert.ok(bp._animNodes.every((n) => n.opacity === 0));
  bp.revealProgress = 0.7;
  assert.ok(bp._animNodes.every((n) => Math.abs(n.opacity - 0.7) < 1e-12), 'BoxPlot revealProgress setter syncs immediately');
  bp.revealProgress = NaN;
  assert.equal(bp.revealProgress, 1);

  const vp = new ViolinPlot({ values: [1, 2, 3, 4, 5], revealProgress: 0 });
  assert.ok(vp._animNodes.every((n) => n.opacity === 0));
  vp.revealProgress = 0.6;
  assert.ok(vp._animNodes.every((n) => Math.abs(n.opacity - 0.6) < 1e-12), 'ViolinPlot revealProgress setter syncs immediately');
  vp.revealProgress = NaN;
  assert.equal(vp.revealProgress, 1);

  // MEDIUM-2: strict validation on DistributionPlot & explicit sub-xRange honored on external Axes
  const dpSubExt = new DistributionPlot({ distribution: 'normal', axes: extAxes, xRange: [0, 2] });
  const subSegs = dpSubExt._curveNode.segments;
  approx(extAxes.p2c(subSegs[0][0].x, subSegs[0][0].y).x, 0, 1e-6);
  approx(extAxes.p2c(subSegs[subSegs.length - 1][3].x, subSegs[subSegs.length - 1][3].y).x, 2, 1e-6);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', axes: { xRange: [0, 1] } }), TypeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', xRange: [5, 1] }), RangeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', yRange: 'bad' }), RangeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', shadedRegions: [null] }), TypeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', shadedRegions: [[]] }), TypeError);

  // MEDIUM-10a: malformed valueRange throws loudly in BoxPlot & ViolinPlot
  assert.throws(() => new BoxPlot({ values: [1, 2, 3], valueRange: 'bad' }), RangeError);
  assert.throws(() => new BoxPlot({ values: [1, 2, 3], valueRange: [10] }), RangeError);
  assert.throws(() => new BoxPlot({ values: [1, 2, 3], valueRange: [5, 2] }), RangeError);
  assert.throws(() => new ViolinPlot({ values: [1, 2, 3], valueRange: 'bad' }), RangeError);
  assert.throws(() => new ViolinPlot({ values: [1, 2, 3], valueRange: [10] }), RangeError);
  assert.throws(() => new ViolinPlot({ values: [1, 2, 3], valueRange: [5, 5] }), RangeError);

  // MEDIUM-10b: explicit fillOpacity: 0 and reg.opacity: 0 respected on discrete PMF bars
  const zeroBarPlot = new DistributionPlot({
    distribution: 'binomial',
    params: { n: 6, p: 0.5 },
    mode: 'pmf',
    fillOpacity: 0,
    shadedRegions: [{ from: 4, to: 6, opacity: 0, color: PALETTE.accentAmber }],
  });
  assert.ok(zeroBarPlot._barNodes.length > 0);
  assert.ok(zeroBarPlot._barNodes.every((b) => b.fillOpacity === 0), 'Explicit fillOpacity: 0 must be respected on PMF bars');
  assert.ok(zeroBarPlot._shadedNodes.length > 0);
  assert.ok(zeroBarPlot._shadedNodes.every((s) => s.node.fillOpacity === 0), 'Explicit reg.opacity: 0 must be respected on shaded PMF bars');

  // MEDIUM-10c: ViolinPlot scales minBandwidth relative to tiny dataSpan
  const tinyViolin = new ViolinPlot({
    values: [1e-6, 2e-6, 3e-6, 4e-6],
    samples: 32,
  });
  const tinyKde = tinyViolin.getSeriesKde(0);
  assert.ok(tinyKde.bandwidth > 0 && tinyKde.bandwidth < 5e-6, `Expected tiny-scale bandwidth ~1e-6, got ${tinyKde.bandwidth}`);
  assert.ok(tinyKde.xs[tinyKde.xs.length - 1] - tinyKde.xs[0] < 2e-5, 'Tiny-scale violin domain must not be blown out by fixed 1e-4 bandwidth');

  // LOW-2: validate strokeWidth >= 0 and finite fillOpacity/boxFillOpacity in [0, 1]
  assert.throws(() => new DistributionPlot({ distribution: 'normal', fillOpacity: -0.1 }), RangeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', fillOpacity: 1.5 }), RangeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', fillOpacity: NaN }), RangeError);
  assert.throws(() => new DistributionPlot({ distribution: 'normal', strokeWidth: -1 }), RangeError);
  assert.throws(() => new BoxPlot({ values: [1, 2, 3], boxFillOpacity: -0.1 }), RangeError);
  assert.throws(() => new BoxPlot({ values: [1, 2, 3], boxFillOpacity: 1.2 }), RangeError);
  assert.throws(() => new BoxPlot({ values: [1, 2, 3], strokeWidth: -2 }), RangeError);
  assert.throws(() => new ViolinPlot({ values: [1, 2, 3], fillOpacity: NaN }), RangeError);
  assert.throws(() => new ViolinPlot({ values: [1, 2, 3], strokeWidth: -0.5 }), RangeError);

  // Discrete CDF Step Function: every segment must be strictly horizontal or strictly vertical
  for (const cfg of [
    { distribution: 'binomial', params: { n: 5, p: 0.4 }, mode: 'cdf' },
    { distribution: 'poisson', params: { lambda: 3 }, mode: 'cdf' },
  ]) {
    const cdfPlot = new DistributionPlot(cfg);
    assert.ok(cdfPlot._curveNode && cdfPlot._curveNode.segments.length >= 4);
    let horiz = 0;
    let vert = 0;
    for (const seg of cdfPlot._curveNode.segments) {
      const dx = Math.abs(seg[3].x - seg[0].x);
      const dy = Math.abs(seg[3].y - seg[0].y);
      assert.ok(dx < 1e-7 || dy < 1e-7, `Discrete CDF (${cfg.distribution}) segment must be orthogonal, got dx=${dx}, dy=${dy}`);
      if (dx >= 1e-7) horiz++;
      if (dy >= 1e-7) vert++;
    }
    assert.ok(horiz >= 3 && vert >= 3, `Discrete CDF (${cfg.distribution}) must have horizontal steps and vertical risers`);
  }
});

test('W9-M5 QA [HIGH-3, HIGH-4, HIGH-6, MEDIUM-3, MEDIUM-4, MEDIUM-6, MEDIUM-7]: GeometryKit scale invariance, pentagram, ConvexHull & updaters', () => {
  // HIGH-4: Circle-line & circle-circle scale invariance for small (1e-5, 1e-10) & large (1000) radii
  for (const r of [1e-5, 1e-10]) {
    assert.deepEqual(computeCircleLineIntersection({ cx: 0, cy: 0, r }, [-2 * r, 2 * r], [2 * r, 2 * r]), [], `r=${r} miss must return []`);
    const tan = computeCircleLineIntersection({ cx: 0, cy: 0, r }, [-2 * r, r], [2 * r, r]);
    assert.equal(tan.length, 1, `r=${r} tangent must return 1 point`);
    approx(Math.hypot(tan[0].x, tan[0].y), r, r * 1e-7);
    const sec = computeCircleLineIntersection({ cx: 0, cy: 0, r }, [-2 * r, 0], [2 * r, 0]);
    assert.equal(sec.length, 2, `r=${r} secant must return 2 points`);
    approx(sec[0].x, -r, r * 1e-7);
    approx(sec[1].x, r, r * 1e-7);

    const ccTwo = computeCircleCircleIntersection({ cx: 0, cy: 0, r }, { cx: 1.2 * r, cy: 0, r });
    assert.equal(ccTwo.length, 2, `r=${r} circle-circle secant must return 2 points`);
    for (const pt of ccTwo) {
      approx(Math.hypot(pt.x, pt.y), r, r * 1e-7);
    }
    const ccDisjoint = computeCircleCircleIntersection({ cx: 0, cy: 0, r }, { cx: 3 * r, cy: 0, r });
    assert.deepEqual(ccDisjoint, []);
  }
  // Large radius r=1000 near-tangent secants must NOT collapse to 1 point, extreme mismatched radii & ultra-tiny radii stay exact
  const largeCL = computeCircleLineIntersection({ cx: 0, cy: 0, r: 1000 }, [-2000, 999.9999], [2000, 999.9999]);
  assert.equal(largeCL.length, 2, 'r=1000 secant at y=999.9999 must return 2 distinct points');
  const largeCC = computeCircleCircleIntersection({ cx: 0, cy: 0, r: 1000 }, { cx: 1999.999999, cy: 0, r: 1000 });
  assert.equal(largeCC.length, 2, 'r=1000 circle-circle at d=1999.999999 must return 2 distinct points');
  const mismatchCC = computeCircleCircleIntersection({ cx: 0, cy: 0, r: 1000 }, { cx: 1000, cy: 0, r: 1e-5 });
  assert.equal(mismatchCC.length, 2, 'Mismatched radii (1000 vs 1e-5) secant must return 2 accurate points');
  for (const pt of mismatchCC) {
    approx(Math.hypot(pt.x, pt.y), 1000, 1e-9);
    approx(Math.hypot(pt.x - 1000, pt.y), 1e-5, 1e-11);
  }
  const ultraR = 1e-160;
  const ultraCL = computeCircleLineIntersection({ cx: 0, cy: 0, r: ultraR }, [-2 * ultraR, 0], [2 * ultraR, 0]);
  assert.equal(ultraCL.length, 2);
  assert.ok(Math.abs(ultraCL[1].x - ultraR) <= ultraR * 1e-13);
  const ultraCC = computeCircleCircleIntersection({ cx: 0, cy: 0, r: ultraR }, { cx: 1.2 * ultraR, cy: 0, r: ultraR });
  assert.equal(ultraCC.length, 2);
  assert.ok(Math.abs(ultraCC[0].x - 0.6 * ultraR) <= ultraR * 1e-13);

  // HIGH-6: Polygon.isConvex() rejects self-intersecting regular pentagram {5/2} & handles duplicate consecutive vertices
  const pentagramVerts = [];
  for (let i = 0; i < 5; i++) {
    const a = (i * 4 * Math.PI) / 5;
    pentagramVerts.push([Math.cos(a) * 100, Math.sin(a) * 100]);
  }
  const pentagram = new Polygon(pentagramVerts);
  assert.equal(pentagram.isConvex(), false, 'Self-intersecting pentagram {5/2} must NOT be convex');
  const regPentVerts = [];
  for (let i = 0; i < 5; i++) {
    const a = (i * 2 * Math.PI) / 5;
    regPentVerts.push([Math.cos(a) * 100, Math.sin(a) * 100]);
  }
  assert.equal(new Polygon(regPentVerts).isConvex(), true);
  assert.equal(new Polygon([...regPentVerts].reverse()).isConvex(), true);
  assert.equal(new Polygon([[0, 0], [100, 0], [100, 0], [100, 100], [0, 100]]).isConvex(), true, 'Convex square with duplicate vertex must remain convex');

  // MEDIUM-7: computeConvexHull scale invariance for tiny valid triangles (1e-6)
  const tinyHull = computeConvexHull([[0, 0], [1e-6, 0], [0, 1e-6]]);
  assert.equal(tinyHull.length, 3);
  approx(polygonSignedArea(tinyHull), 5e-13, 1e-20);
  assert.throws(() => computeConvexHull([[0, 0], [1e-6, 1e-6], [2e-6, 2e-6]]), RangeError);

  // MEDIUM-3: ConvexHull infers shared parent (zero double-translation inside translated Group) & supports opts.worldSpace / opts.parent
  const grp = new Group({ x: 300, y: 200 });
  const gn1 = new Node({ x: 0, y: 0 });
  const gn2 = new Node({ x: 100, y: 0 });
  const gn3 = new Node({ x: 50, y: 80 });
  grp.add(gn1, gn2, gn3);
  const localHull = new ConvexHull([gn1, gn2, gn3]);
  grp.add(localHull);
  const localVerts = localHull.getVertices();
  assert.ok(localVerts.every((v) => v.x >= -1e-9 && v.x <= 100 + 1e-9 && v.y >= -1e-9 && v.y <= 80 + 1e-9),
    'ConvexHull mounted in shared Group must use parent-local vertices (no double translation)');
  const worldHull = new ConvexHull([gn1, gn2, gn3], { worldSpace: true });
  assert.ok(worldHull.getVertices().every((v) => v.x >= 300 - 1e-9 && v.y >= 200 - 1e-9),
    'ConvexHull({ worldSpace: true }) must produce world-space vertices');
  // Unmounted world-space Nodes with explicit opts.parent must also convert into parent-local space
  const unmountedHull = new ConvexHull(
    [new Node({ x: 300, y: 200 }), new Node({ x: 400, y: 200 }), new Node({ x: 350, y: 280 })],
    { parent: grp },
  );
  assert.ok(unmountedHull.getVertices().every((v) => v.x >= -1e-9 && v.x <= 100 + 1e-9 && v.y >= -1e-9 && v.y <= 80 + 1e-9),
    'ConvexHull(unmounted nodes, { parent }) must convert into parent-local space');
  assert.throws(() => new ConvexHull([gn1, gn2, gn3], { parent: new Group({ scaleX: 0 }) }), RangeError);
  assert.throws(() => new ConvexHull([gn1, gn2, gn3], { parent: {} }), TypeError);

  // MEDIUM-4: bindCircumcircle & bindIncircle reject non-VectorPath and handle singular scaleX === 0
  const plainNode = new Node();
  assert.throws(() => bindCircumcircle(plainNode, [0, 0], [10, 0], [0, 10]), TypeError);
  assert.throws(() => bindIncircle(plainNode, [0, 0], [10, 0], [0, 10]), TypeError);

  const singCc = new Circumcircle([0, 0], [60, 0], [0, 80]);
  const hSing = bindCircumcircle(singCc, [0, 0], [60, 0], [0, 80]);
  assert.equal(singCc.visible, true);
  singCc.scaleX = 0;
  hSing.updater(singCc, 0, 0, null);
  assert.equal(singCc.visible, false, 'Singular scaleX === 0 must hide Circumcircle cleanly');
  singCc.scaleX = 1;
  hSing.updater(singCc, 0, 0, null);
  assert.equal(singCc.visible, true, 'Circumcircle must restore visibility once scaleX is non-singular');
  hSing.stop();

  // Singular parent matrix must also hide cleanly instead of falling back to world space
  const singRoot = new Group();
  const singParent = new Group({ scaleX: 0 });
  const spa = new Node({ x: 0, y: 0 });
  const spb = new Node({ x: 60, y: 0 });
  const spc = new Node({ x: 0, y: 80 });
  const spCc = new Circumcircle([0, 0], [60, 0], [0, 80]);
  singRoot.add(spa, spb, spc, singParent);
  singParent.add(spCc);
  const hSingParent = bindCircumcircle(spCc, spa, spb, spc);
  assert.equal(spCc.visible, false, 'Singular parent matrix must hide Circumcircle cleanly');
  singParent.scaleX = 1;
  hSingParent.updater(spCc, 0, 0, null);
  assert.equal(spCc.visible, true);
  hSingParent.stop();

  // MEDIUM-6: bindPerpendicularFoot preserves true world-space perpendicularity under non-uniform parent scale
  const nuGrp = new Group({ scaleX: 2, scaleY: 1 });
  const pa = new Node({ x: 0, y: 0 });
  const pb = new Node({ x: 100, y: 100 });
  const pp = new Node({ x: 0, y: 100 });
  const pFoot = new Node();
  nuGrp.add(pa, pb, pp, pFoot);
  const hNu = bindPerpendicularFoot(pFoot, pp, pa, pb);
  const aW = pa.getWorldPosition();
  const bW = pb.getWorldPosition();
  const pW = pp.getWorldPosition();
  const fW = pFoot.getWorldPosition();
  const worldDot = (pW.x - fW.x) * (bW.x - aW.x) + (pW.y - fW.y) * (bW.y - aW.y);
  approx(worldDot, 0, 1e-9, 'Foot must be perpendicular in world space under non-uniform parent scale');
  approx(fW.x, 40, 1e-9);
  approx(fW.y, 20, 1e-9);
  hNu.stop();

  // HIGH-3: Degeneracy tracking must NOT clobber tl.set(node, { visible: false }) across degenerate -> non-degenerate seeks!
  const stage = new Stage({ grainOpacity: 0 });
  const tl = new Timeline({ fps: 60, duration: 2 });
  const la = new Node({ x: -100, y: 0 });
  const lb = new Node({ x: 100, y: 0 });
  const lc = new Node({ x: 0, y: -100 });
  const foot2 = new Node({ visible: true });
  const cc2 = new Circumcircle([-100, 0], [100, 0], [0, -100]);
  stage.add(la, lb, lc, foot2, cc2);
  tl.registerRoot(stage.root);

  bindPerpendicularFoot(foot2, lc, la, lb);
  bindCircumcircle(cc2, la, lb, lc);

  // Move C through y=0 at frame 60 (collinear -> cc2 degenerate), and hide foot2 & cc2 at t=1.5s (frame 90)
  tl.to(lc, { y: 100 }, { at: 0, duration: 2, ease: 'linear' });
  tl.set(foot2, { visible: false }, { at: 1.5 });
  tl.set(cc2, { visible: false }, { at: 1.5 });
  tl.bake();

  tl.evaluateFrame(0);
  assert.equal(foot2.visible, true);
  assert.equal(cc2.visible, true);

  tl.evaluateFrame(60); // collinear frame
  assert.equal(cc2.visible, false);

  tl.evaluateFrame(90); // non-degenerate, explicitly hidden by tl.set!
  assert.equal(foot2.visible, false, 'tl.set(foot2, { visible: false }) must NOT be clobbered');
  assert.equal(cc2.visible, false, 'tl.set(cc2, { visible: false }) must NOT be clobbered after visiting degenerate frame 60');

  tl.evaluateFrame(30); // back to non-degenerate visible frame
  assert.equal(foot2.visible, true);
  assert.equal(cc2.visible, true);

  // HIGH-3 corner case: degenerate AT BIND TIME (immediate: true) + tl.set(visible: false) on later non-degenerate frame
  const stageDeg = new Stage({ grainOpacity: 0 });
  const tlDeg = new Timeline({ fps: 60, duration: 2 });
  const da = new Node({ x: -100, y: 0 });
  const db = new Node({ x: 100, y: 0 });
  const dc = new Node({ x: 0, y: 0 }); // collinear at bind!
  const ccDeg = new Circumcircle([-100, 0], [100, 0], [0, -100]);
  stageDeg.add(da, db, dc, ccDeg);
  tlDeg.registerRoot(stageDeg.root);
  bindCircumcircle(ccDeg, da, db, dc);
  assert.equal(ccDeg.visible, false, 'Degenerate-at-bind Circumcircle must hide immediately');
  tlDeg.to(dc, { y: 100 }, { at: 0, duration: 2, ease: 'linear' });
  tlDeg.set(ccDeg, { visible: false }, { at: 1.5 });
  tlDeg.bake();

  tlDeg.evaluateFrame(0);
  assert.equal(ccDeg.visible, false, 'Frame 0 remains hidden while collinear');
  tlDeg.evaluateFrame(30);
  assert.equal(ccDeg.visible, true, 'Frame 30 restores visibility once non-degenerate');
  tlDeg.evaluateFrame(90);
  assert.equal(ccDeg.visible, false, 'Frame 90 respects tl.set(visible: false) even after degenerate-at-bind');
  tlDeg.evaluateFrame(30);
  assert.equal(ccDeg.visible, true, 'Backward seek to frame 30 restores visibility cleanly');
  tlDeg.evaluateFrame(0);
  assert.equal(ccDeg.visible, false, 'Backward seek to collinear frame 0 hides cleanly');
});

test('W9-M5 QA [MEDIUM-1, LOW-3, LOW-5]: MathTable pre-built TextNode alignment, headerFontSize validation & live DOM MathExpr sync', () => {
  // LOW-3: validate headerFontSize > 0 and finite
  assert.throws(() => new MathTable({ headers: ['x'], rows: [['1']], headerFontSize: 0 }), RangeError);
  assert.throws(() => new MathTable({ headers: ['x'], rows: [['1']], headerFontSize: -16 }), RangeError);
  assert.throws(() => new MathTable({ headers: ['x'], rows: [['1']], headerFontSize: NaN }), RangeError);

  // MEDIUM-1: pre-built TextNode with align:'left' or align:'right' lands accurately in cell (not shifted by ±width/2)
  const leftTxt = new TextNode({ text: 'Trái', align: 'left', fontSize: 20 });
  const rightTxt = new TextNode({ text: 'Phải', align: 'right', fontSize: 20 });
  const centerTxt = new TextNode({ text: 'Giữa', align: 'left', fontSize: 20 });
  const mt = new MathTable({
    rows: [[leftTxt, centerTxt, rightTxt]],
    colWidths: [200, 200, 200],
    colAligns: ['left', 'center', 'right'],
    cellPaddingX: 20,
  });

  const c0 = mt.getCell(0, 0);
  const lb0 = leftTxt.getLocalBounds();
  approx(leftTxt.x + lb0.x, c0.x + mt.cellPaddingX, 1e-6, 'Left-aligned pre-built TextNode visual left edge');

  const c1 = mt.getCell(0, 1);
  const lb1 = centerTxt.getLocalBounds();
  approx(centerTxt.x + lb1.x + lb1.width * 0.5, c1.x + c1.width * 0.5, 1e-6, 'Center-aligned pre-built align:"left" TextNode visual center');

  const c2 = mt.getCell(0, 2);
  const lb2 = rightTxt.getLocalBounds();
  approx(rightTxt.x + lb2.x + lb2.width, c2.x + c2.width - mt.cellPaddingX, 1e-6, 'Right-aligned pre-built TextNode visual right edge');

  // LOW-5: MathExpr in left/right column re-syncs x via _syncDomTransform() when live DOM width differs from analytical estimate
  const mtMath = new MathTable({
    rows: [['x^2 + 1', 'y', '\\frac{a}{b}']],
    colWidths: [240, 160, 240],
    colAligns: ['left', 'center', 'right'],
    cellPaddingX: 16,
  });
  const mLeft = mtMath.getCell(0, 0).node;
  const mRight = mtMath.getCell(0, 2).node;
  assert.equal(typeof mLeft._syncDomTransform, 'function');
  assert.equal(typeof mRight._syncDomTransform, 'function');

  // Simulate DOM measurement returning a different exact width (100px for mLeft, 80px for mRight)
  mLeft.getLocalBounds = () => ({ x: -50, y: -14, width: 100, height: 28 });
  mRight.getLocalBounds = () => ({ x: -40, y: -14, width: 80, height: 28 });
  mLeft._syncDomTransform();
  mRight._syncDomTransform();
  const mc0 = mtMath.getCell(0, 0);
  const mc2 = mtMath.getCell(0, 2);
  approx(mLeft.x - 50, mc0.x + mtMath.cellPaddingX, 1e-6, 'Left-aligned MathExpr snaps to live measured DOM left edge');
  approx(mRight.x + 40, mc2.x + mc2.width - mtMath.cellPaddingX, 1e-6, 'Right-aligned MathExpr snaps to live measured DOM right edge');

  // LOW-5 Timeline parity: DOM-synced alignment must survive Timeline.evaluateFrame() resetToInitialState() on Frame 1+
  const mtStage = new Stage({ grainOpacity: 0 });
  const mtTl = new Timeline({ fps: 60, duration: 2 });
  const mtAnim = new MathTable({
    rows: [['x^2 + 1', '\\frac{a}{b}']],
    colWidths: [240, 240],
    colAligns: ['left', 'right'],
    cellPaddingX: 16,
  });
  mtStage.add(mtAnim);
  mtTl.registerRoot(mtStage.root);
  mtTl.to(mtAnim, { y: 20 }, { at: 0, duration: 1 });
  mtTl.bake();

  const aLeft = mtAnim.getCell(0, 0).node;
  const aRight = mtAnim.getCell(0, 1).node;
  const ac0 = mtAnim.getCell(0, 0);
  const ac1 = mtAnim.getCell(0, 1);
  const noopCtx = { save() {}, restore() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };

  mtTl.evaluateFrame(0);
  aLeft.getLocalBounds = () => ({ x: -70, y: -14, width: 140, height: 28 });
  aRight.getLocalBounds = () => ({ x: -60, y: -14, width: 120, height: 28 });
  aLeft._syncDomTransform();
  aRight._syncDomTransform();
  approx(aLeft.x - 70, ac0.x + mtAnim.cellPaddingX, 1e-6, 'Frame 0 left MathExpr DOM-aligned');
  approx(aRight.x + 60, ac1.x + ac1.width - mtAnim.cellPaddingX, 1e-6, 'Frame 0 right MathExpr DOM-aligned');

  // Frame 1 triggers resetToInitialState() before draw()
  mtTl.evaluateFrame(1);
  mtAnim.draw(noopCtx);
  approx(aLeft.x - 70, ac0.x + mtAnim.cellPaddingX, 1e-6, 'Frame 1 left MathExpr preserves DOM alignment after Timeline reset');
  approx(aRight.x + 60, ac1.x + ac1.width - mtAnim.cellPaddingX, 1e-6, 'Frame 1 right MathExpr preserves DOM alignment after Timeline reset');
});
