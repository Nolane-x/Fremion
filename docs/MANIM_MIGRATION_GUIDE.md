# Migrating from Manim CE v0.22.1 (Python) to Fremion (JavaScript ESM)

Fremion delivers **Manim CE v0.22.1** mathematical expressive power with **integer-frame determinism**, **zero Python/TeXLive/WebGL installs**, **bundled offline KaTeX + Vietnamese NFC fonts**, **motion-coupled 48 kHz broadcast audio**, and **Browser/Desktop Studio v6**.

See [docs/MANIM_PARITY_MATRIX.md](MANIM_PARITY_MATRIX.md) for the complete 120-row parity verification matrix and [scenes/examples/manim/](../scenes/examples/manim/) for 6 runnable, QA-audited tutorial scenes.

---

## 1. Coordinate System & Constants

Manim CE uses a `[-7.11, +7.11] × [-4, +4]` Y-up unit space. Fremion uses a centered `1920×1080` screen-pixel stage (`[-960, +960] × [-540, +540]`, Y-down Canvas2D) with safe margins (`safeX = 120`, `safeY = 80`). `src/primitives/manim-compat.js` exports familiar direction constants (`ORIGIN`, `UP`, `DOWN`, `LEFT`, `RIGHT`, `UL`, `UR`, `DL`, `DR`, `IN`, `OUT`), `PI`, `TAU`, `DEGREES`, `MANIM_UNIT_PX = 100`, and `scaleVec(v, s)`.

```js
import { ORIGIN, UP, RIGHT, PI, TAU, DEGREES, MANIM_UNIT_PX, scaleVec } from './src/index.js';

const offset = scaleVec(RIGHT, 2 * MANIM_UNIT_PX); // [200, 0] px
const upOne  = scaleVec(UP, MANIM_UNIT_PX);        // [0, -100] px
```

---

## 2. `Scene.construct`, `self.play`, `node.animate`, `VGroup` & Basic Shapes

### Manim CE (Python)
```python
class BasicShapes(Scene):
    def construct(self):
        c = Circle(radius=1.0, color=BLUE).shift(LEFT * 2)
        s = Square(side_length=1.6).shift(RIGHT * 2)
        group = VGroup(c, s)
        self.play(Create(c), Create(s))
        self.play(c.animate.shift(RIGHT).scale(1.2).set_color(YELLOW))
        self.play(ReplacementTransform(s, Square().rotate(PI / 4).shift(RIGHT * 2)))
        self.play(FadeOut(group))
```

### Fremion (JavaScript ESM)
```js
import {
  PALETTE, Scene, defineScene,
  Circle, Square, VGroup,
  Create, ReplacementTransform, FadeOut,
  RIGHT, scaleVec,
} from './src/index.js';

export class BasicShapes extends Scene {
  construct() {
    const c = new Circle({ radius: 90, color: PALETTE.accentSlate, x: -240, y: 0 });
    const s = new Square({ sideLength: 160, color: PALETTE.ink, x: 240, y: 0 });
    const group = new VGroup(c, s);
    this.add(group);

    this.play(new Create(c, { runTime: 0.8 }), new Create(s, { runTime: 0.8 }));
    this.play(c.animate.shift(scaleVec(RIGHT, 80)).scale(1.2).setColor(PALETTE.accentAmber), { runTime: 0.9 });

    const diamond = new Square({ sideLength: 160, color: PALETTE.accentSlate, x: 240, y: 0, rotation: Math.PI / 4 });
    this.play(new ReplacementTransform(s, diamond, { runTime: 0.9 }));
    this.play(new FadeOut(diamond, { runTime: 0.5 }));
  }
}

export default defineScene(BasicShapes, { id: 'basic_shapes', fps: 60 });
```

Runnable tutorial: [scenes/examples/manim/01-basic-shapes-and-animate.js](../scenes/examples/manim/01-basic-shapes-and-animate.js)

---

## 3. `MathTex`, `Write`, `TransformMatchingTex`, `Indicate`, `Circumscribe` & `MathTable`

### Manim CE (Python)
```python
eq1 = MathTex("a^2", "+", "b^2", "=", "c^2")
eq2 = MathTex("c^2", "=", "a^2", "+", "b^2")
self.play(Write(eq1))
self.play(TransformMatchingTex(eq1, eq2, path_arc=0.5))
self.play(Indicate(eq2), Circumscribe(eq2))
tbl = MathTable([["9", "16", "25"], ["25", "144", "169"]])
```

### Fremion (JavaScript ESM)
```js
import {
  PALETTE, MathTex, MathTable, MarkupText,
  Write, TransformMatchingTex, Indicate, Circumscribe, FadeIn,
} from './src/index.js';

// Passing an array auto-instruments deterministic scoped \htmlId tokens for TransformMatchingTex!
const eq1 = new MathTex(['a^2', '+', 'b^2', '=', 'c^2'], { y: -160, fontSize: 54 });
const eq2 = new MathTex(['c^2', '=', 'a^2', '+', 'b^2'], { y: -160, fontSize: 54 });

this.play(new Write(eq1, { runTime: 0.9 }));
this.play(new TransformMatchingTex(eq1, eq2, { runTime: 1.0, pathArc: 0.55 }));
this.play(new Indicate(eq2, { color: PALETTE.accentAmber }), new Circumscribe(eq2, { color: PALETTE.accentAmber }));

const tbl = new MathTable({
  y: 140,
  headers: ['a^2', 'b^2', 'c^2'],
  rows: [['9', '16', '25'], ['25', '144', '169']],
});
this.play(new FadeIn(tbl));
```

Runnable tutorial: [scenes/examples/manim/02-math-tex-and-matching.js](../scenes/examples/manim/02-math-tex-and-matching.js)

---

## 4. `Axes.getArea`, `getRiemannRectangles`, `ValueTracker`, `AlwaysRedraw` & `DistributionPlot`

### Manim CE (Python)
```python
axes = Axes(x_range=[0, 3, 1], y_range=[0, 3.5, 1])
f_graph = axes.plot(lambda x: 0.35 * x**2 + 0.45)
g_graph = axes.plot(lambda x: 1.15 + 0.45 * x)
area = axes.get_area(f_graph, x_range=[0.25, 2.85], bounded_graph=g_graph)
dx = ValueTracker(0.55)
rects = always_redraw(lambda: axes.get_riemann_rectangles(f_graph, x_range=[0.25, 2.85], dx=dx.get_value()))
self.play(dx.animate.set_value(0.14), run_time=2.4)
```

### Fremion (JavaScript ESM)
```js
import { PALETTE, Axes, ValueTracker, AlwaysRedraw, DistributionPlot } from './src/index.js';

const axes = new Axes({ x: -360, y: 20, width: 610, height: 410, xRange: [0, 3.2, 1], yRange: [0, 3.4, 1] });
const f = (x) => 0.35 * x * x + 0.45;
const g = (x) => 1.15 + 0.45 * x;
axes.plot(f, { color: PALETTE.accentSlate, xRange: [0.1, 3.0] });
axes.getArea(f, { xRange: [0.25, 2.85], boundedGraph: g, color: PALETTE.accentAmber, opacity: 0.25 });

const dx = new ValueTracker(0.55, { name: 'dx' });
axes.add(new AlwaysRedraw({
  builder: () => axes.getRiemannRectangles(f, {
    xRange: [0.25, 2.85],
    dx: dx.value,
    colors: ['#3B82F6', PALETTE.accentSlate],
    attach: false,
  }),
}));

const normal = new DistributionPlot({
  distribution: 'normal',
  params: { mu: 0, sigma: 1 },
  x: 415,
  y: 20,
  shadedRegions: [{ from: -1, to: 1, color: PALETTE.accentAmber, opacity: 0.35 }],
});

this.timeline.to(dx, { value: 0.14 }, { at: 0.5, duration: 2.4, ease: 'power3.inOut' });
```

Runnable tutorial: [scenes/examples/manim/03-calculus-and-riemann.js](../scenes/examples/manim/03-calculus-and-riemann.js)

---

## 5. `MovingCamera`, `MultiCamera`, `nextSection` & `ChangeSpeed`

### Manim CE (Python)
```python
class CameraDemo(MovingCameraScene):
    def construct(self):
        self.next_section("overview")
        self.play(ChangeSpeed(MoveAlongPath(dot, orbit, run_time=2), speedinfo={0: 1.6, 0.5: 0.45, 1: 1.6}))
        self.next_section("closeup")
        self.play(self.camera.frame.animate.scale(0.85).move_to(dot))
```

### Fremion (JavaScript ESM)
```js
import { MovingCamera, MultiCamera, MoveAlongPath, ChangeSpeed } from './src/index.js';

const mainCam = new MovingCamera({ x: 0, y: 0, zoom: 1.0 });
const pipCam  = new MovingCamera({ x: -240, y: 0, zoom: 1.9 });
this.setCamera(MultiCamera.pictureInPicture(mainCam, pipCam, { corner: 'bottom-right' }));
pipCam.trackNode(dot);

this.nextSection('overview');
this.play(new ChangeSpeed(new MoveAlongPath(dot, orbit, { runTime: 2.0 }), { 0: 1.6, 0.5: 0.45, 1: 1.6 }));

this.nextSection('closeup');
this.timeline.to(mainCam, { x: -120, y: 15, zoom: 1.18 }, { at: this.time, duration: 1.0 });
this.wait(1.3);
```

Runnable tutorial: [scenes/examples/manim/04-multi-camera-and-sections.js](../scenes/examples/manim/04-multi-camera-and-sections.js)

---

## 6. Pure Canvas2D `Camera3D`, `Viewport3D` & `Mesh3D` (Zero WebGL)

```js
import { Viewport3D, Camera3D, Mesh3D, Material3D, extrude2D, revolve2D } from './src/index.js';

const cam = new Camera3D({ phi: 1.12, theta: -0.65, distance: 10, scalePx: 118 });
cam.lookAt([0, 0, 0]);
cam.begin3DillusionCameraRotation({ rate: 0.75, originPhi: 1.12, originTheta: -0.65 });

const vp = new Viewport3D({ width: 1200, height: 540, camera3d: cam });
const smoothCube = Mesh3D.box({ width: 1.8, height: 1.8, depth: 1.8 }).subdivide({ scheme: 'catmull-clark', levels: 2 });
smoothCube.material = new Material3D({ shader: 'phong', color: '#60A5FA', texture: 'checker' });
vp.add3D(smoothCube);
```

Runnable tutorial: [scenes/examples/manim/05-3d-mesh-and-camera3d.js](../scenes/examples/manim/05-3d-mesh-and-camera3d.js)

---

## 7. `SvgMobject`, Reactive Geometry (`Circumcircle`/`Incircle`/`ConvexHull`) & Statistical Plots

```js
import {
  SvgMobject, Write, Circumcircle, Incircle, ConvexHull,
  bindCircumcircle, bindIncircle, BoxPlot, ViolinPlot,
} from './src/index.js';

const emblem = new SvgMobject({ svg: rawSvgString, width: 250, height: 250, x: -500 });
this.play(new Write(emblem, { runTime: 1.1 }));

const circum = new Circumcircle([-140, 95], [110, 105], [-25, -105]);
bindCircumcircle(circum, ptA, ptB, ptC);

const box = new BoxPlot({ series: [{ label: 'A', values: sampleA }], x: 475, y: -135 });
const violin = new ViolinPlot({ series: [{ label: 'A', values: sampleA }], x: 475, y: 165 });
```

Runnable tutorial: [scenes/examples/manim/06-svg-geometry-and-stats.js](../scenes/examples/manim/06-svg-geometry-and-stats.js)

---

## 8. CLI Workflow Comparison (Partial & Section Rendering)

| Task | Manim CE v0.22.1 CLI | Fremion CLI |
|---|---|---|
| Interactive live preview | `manim -pql scene.py MyScene` | `node bin/fremion.js studio scene.js --port 4173` |
| Desktop native app window | *(external plugin)* | `node bin/fremion.js studio scene.js --desktop` |
| Render full 1080p60 MP4 | `manim -qh scene.py MyScene` | `node bin/fremion.js render scene.js --out output.mp4` |
| Render a single section | `manim --save_sections ...` | `node bin/fremion.js render scene.js --section closeup --out closeup.mp4` |
| Render frame range | `manim -n 10,20 ...` | `node bin/fremion.js render scene.js --start-frame 60 --end-frame 180 --out clip.mp4` |
| Capture keyframe PNG | `manim -s scene.py MyScene` | `node bin/fremion.js thumbnail scene.js --frame 120 --out frame.png` |
| Automated Visual + Audio QA | *(manual inspection)* | `node bin/fremion.js audit scene.js --full` |

---

## 9. Extending Fremion via `PluginRegistry`

```js
import { PluginRegistry, defaultPluginRegistry, VectorPath, Animation } from './src/index.js';

class CustomHexagon extends VectorPath { /* ... */ }
class PulseGlow extends Animation { /* ... */ }

const registry = defaultPluginRegistry.createChild();
registry.register({
  name: 'acme-math-pack',
  version: '1.0.0',
  primitives: { CustomHexagon },
  animations: { PulseGlow },
  easings: { snap: (t) => t * t * (3 - 2 * t) },
  hooks: {
    'scene:beforeConstruct': (payload) => ({ initialized: true, id: payload.id }),
  },
});

const HexCtor = registry.getPrimitive('CustomHexagon');
const hookResults = registry.runHooks('scene:beforeConstruct', { id: 'demo' });
registry.unregister('acme-math-pack'); // Cleanly removes all contributed entries & hooks
```
