import test from 'node:test';
import assert from 'node:assert/strict';
import { Node, Group, mulMatrix, invertMatrix } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';

class BoxNode extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'box', ...opts });
    this.width = opts.width ?? 100;
    this.height = opts.height ?? 50;
    this.points = opts.points ?? [1, 2];
    this.style = opts.style ?? { stroke: '#FFFFFF' };
    this.weights = opts.weights ?? new Float32Array([0.5, 1.0]);
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }

  draw(ctx) {
    ctx.fillRect(-this.width * 0.5, -this.height * 0.5, this.width, this.height);
  }
}

test('Node IDs are deterministically stage-scoped with zero cross-stage leakage', () => {
  const s1 = new Stage();
  const s2 = new Stage();

  const g1 = new Group();
  const c1 = new BoxNode();
  g1.add(c1);
  s1.add(g1);

  const g2 = new Group();
  const c2 = new BoxNode();
  g2.add(c2);
  s2.add(g2);

  assert.equal(g1.id, 'group_1');
  assert.equal(c1.id, 'box_1');
  assert.equal(g2.id, 'group_1');
  assert.equal(c2.id, 'box_1');

  const explicit = new BoxNode({ id: 'hero_eq' });
  s1.add(explicit);
  assert.equal(explicit.id, 'hero_eq');
});

test('Node captureInitialState deep-clones arrays, typed arrays, clipRect, and nested objects', () => {
  const n = new BoxNode({
    clipRect: { x: -10, y: -10, w: 20, h: 20 },
    points: [10, 20],
    style: { stroke: '#FFFFFF', nested: { width: 2 } },
    weights: new Float32Array([1, 2]),
  });
  n.meta.custom = 'preserve_me';
  n._domElement = { nodeType: 1, nodeName: 'DIV' }; // DOM ref skipped

  n.captureInitialState();

  // Mutate everything
  n.x = 500;
  n.clipRect.width = 999;
  n.points.push(30);
  n.style.stroke = '#000000';
  n.style.nested.width = 99;
  n.weights[0] = 888;

  n.resetToInitialState();

  assert.equal(n.x, 0);
  assert.deepEqual(n.clipRect, { x: -10, y: -10, width: 20, height: 20 });
  assert.deepEqual(n.points, [10, 20]);
  assert.deepEqual(n.style, { stroke: '#FFFFFF', nested: { width: 2 } });
  assert.deepEqual(Array.from(n.weights), [1, 2]);
  assert.equal(n.meta.custom, 'preserve_me');

  // Ensure resetting twice still leaves snapshot uncorrupted
  n.points.push(44);
  n.resetToInitialState();
  assert.deepEqual(n.points, [10, 20]);
});

test('Node affine getWorldPosition, getWorldBounds, and getScreenBounds account for rotation and ancestor scale', () => {
  const parent = new Group({ x: 100, y: 50, rotation: Math.PI / 2, scaleX: 2, scaleY: 3 });
  const child = new BoxNode({ x: 10, y: 0, width: 20, height: 10, rotation: 0, scaleX: -1, scaleY: 1 });
  parent.add(child);

  // Local (10, 0) rotated 90 deg with parent scaleX=2 -> world offset (0, 20) + (100, 50) = (100, 70)
  const wp = child.getWorldPosition();
  assert.ok(Math.abs(wp.x - 100) < 1e-9);
  assert.ok(Math.abs(wp.y - 70) < 1e-9);

  // Child local width=20 (scaled by -1 -> span 20 along local x -> world y scaled by 2 => 40)
  // Child local height=10 (scaled by 1 -> span 10 along local y -> rotated 90 deg to world -x, parent scaleY=3 => 30)
  const wb = child.getWorldBounds();
  assert.ok(Math.abs(wb.width - 30) < 1e-9, `Expected width 30, got ${wb.width}`);
  assert.ok(Math.abs(wb.height - 40) < 1e-9, `Expected height 40, got ${wb.height}`);
  assert.ok(Math.abs(wb.x - (100 - 15)) < 1e-9);
  assert.ok(Math.abs(wb.y - (70 - 20)) < 1e-9);

  // Screen bounds under zoomed camera
  const cam = new Camera({ x: 100, y: 70, zoom: 2 });
  const sb = child.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - 60) < 1e-9);
  assert.ok(Math.abs(sb.height - 80) < 1e-9);
  assert.ok(Math.abs((sb.x + sb.width * 0.5) - 960) < 1e-9);
  assert.ok(Math.abs((sb.y + sb.height * 0.5) - 540) < 1e-9);

  // HUD node (parallax = 0) ignores camera pan & zoom
  const hud = new BoxNode({ x: 0, y: 400, width: 100, height: 40, parallax: 0 });
  const hsb = hud.getScreenBounds(cam, 1920, 1080, 0);
  assert.deepEqual(hsb, { x: 960 - 50, y: 540 + 400 - 20, width: 100, height: 40 });
});

test('Node render isolates blendMode and glowBlur/glowColor from children', () => {
  const parent = new BoxNode({
    blendMode: 'lighter',
    glowColor: '#EAB308',
    glowBlur: 18,
    clipRect: { x: -50, y: -25, w: 100, h: 50 },
  });
  const child = new BoxNode({ x: 10, y: 10 });
  parent.add(child);

  const statesDuringDraw = [];
  const stack = [];
  const ctx = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    save() {
      stack.push({
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
        shadowColor: this.shadowColor,
        shadowBlur: this.shadowBlur,
      });
    },
    restore() {
      const prev = stack.pop();
      Object.assign(this, prev);
    },
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect() {
      statesDuringDraw.push({
        gco: this.globalCompositeOperation,
        shadowColor: this.shadowColor,
        shadowBlur: this.shadowBlur,
      });
    },
  };

  parent.render(ctx, 0, null);

  assert.equal(statesDuringDraw.length, 2);
  // Parent draw received glow + blendMode
  assert.deepEqual(statesDuringDraw[0], {
    gco: 'lighter',
    shadowColor: '#EAB308',
    shadowBlur: 18,
  });
  // Child draw stayed completely clean!
  assert.deepEqual(statesDuringDraw[1], {
    gco: 'source-over',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
  });
});

test('invertMatrix inverts affine matrices and returns null for singular matrices', () => {
  const g = new Group({ x: 120, y: -45, rotation: 0.7, scaleX: 2, scaleY: -3 });
  const m = g.getWorldMatrix();
  const inv = invertMatrix(m);
  assert.ok(Array.isArray(inv));
  const prod = mulMatrix(m, inv);
  const expected = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < 6; i++) {
    assert.ok(Math.abs(prod[i] - expected[i]) < 1e-9);
  }

  const singular = new Group({ scaleX: 0, scaleY: 2 });
  assert.equal(invertMatrix(singular.getWorldMatrix()), null);
});

test('getEffectiveParallax returns 0 for stage.hud.add and nested HUD groups, and ignores nested parallax=0 under stage.root', () => {
  const stage = new Stage();
  stage.camera.x = 500;
  stage.camera.y = -200;
  stage.camera.zoom = 2.5;

  const hudDirect = new BoxNode({ x: 10, y: 20, width: 100, height: 40 });
  const hudViaMethod = new BoxNode({ x: 10, y: 20, width: 100, height: 40 });
  const hudGroup = new Group({ x: 5, y: -5 });
  const hudChild = new BoxNode({ x: 5, y: 25, width: 100, height: 40 });
  hudGroup.add(hudChild);

  stage.hud.add(hudDirect, hudGroup);
  stage.addHud(hudViaMethod);

  assert.equal(stage.hud.getEffectiveParallax(), 0);
  assert.equal(hudDirect.getEffectiveParallax(), 0);
  assert.equal(hudGroup.getEffectiveParallax(), 0);
  assert.equal(hudChild.getEffectiveParallax(), 0);
  assert.deepEqual(
    hudDirect.getScreenBounds(stage.camera, 1920, 1080, 0),
    hudViaMethod.getScreenBounds(stage.camera, 1920, 1080, 0)
  );
  assert.deepEqual(
    hudChild.getScreenBounds(stage.camera, 1920, 1080, 0),
    hudViaMethod.getScreenBounds(stage.camera, 1920, 1080, 0)
  );

  // Nested parallax=0 inside stage.root inherits top-level world node parallax
  const worldGroup = new Group({ parallax: 0.4 });
  const nestedZero = new BoxNode({ parallax: 0 });
  worldGroup.add(nestedZero);
  stage.add(worldGroup);
  assert.equal(nestedZero.getEffectiveParallax(), 0.4);

  // Top-level stage.root node with parallax=0 returns 0 for itself and descendants
  const topZeroGroup = new Group({ parallax: 0 });
  const topZeroChild = new BoxNode({ parallax: 1 });
  topZeroGroup.add(topZeroChild);
  stage.add(topZeroGroup);
  assert.equal(topZeroGroup.getEffectiveParallax(), 0);
  assert.equal(topZeroChild.getEffectiveParallax(), 0);
});
