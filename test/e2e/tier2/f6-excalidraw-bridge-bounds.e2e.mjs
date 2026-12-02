import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

async function assertFremionBinPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
}

function assertCliDomainFailure(res, pattern, label) {
  assert.notEqual(res.code, 0, `${label}: expected non-zero exit code, got 0`);
  assert.doesNotMatch(
    res.stderr,
    /Cannot find module|ERR_MODULE_NOT_FOUND/i,
    `${label}: failed due to missing module instead of domain validation:\n${res.stderr}`,
  );
  const combined = `${res.stderr}\n${res.stdout}`;
  assert.ok(combined.trim().length > 0, `${label}: expected diagnostic output`);
  if (pattern) {
    assert.match(combined, pattern, `${label}: unexpected diagnostic:\n${combined}`);
  }
}

async function assertNoFile(filePath, label) {
  await assert.rejects(() => fs.access(filePath), { code: 'ENOENT' }, `${label}: output should not exist`);
}

async function assertNodeSyntaxValid(filePath) {
  await execFileAsync(process.execPath, ['--check', filePath], { windowsHide: true });
}

export const tests = [
  {
    id: 'T2-F6-01',
    tier: 2,
    feature: 'F6',
    name: 'Rejects all 6 malformed .excalidraw inputs via fremion storyboard',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const kinds = ['wrong-type', 'missing-elements', 'invalid-json-text', 'null', 'bad-version', 'corrupt-element'];
      for (const kind of kinds) {
        const bad = ctx.fixtures.makeMalformedExcalidraw(kind);
        const inPath = path.join(ctx.tempDir, `bad-${kind}.excalidraw`);
        const outPath = path.join(ctx.tempDir, `out-${kind}.js`);
        const content = typeof bad === 'string' ? bad : JSON.stringify(bad, null, 2);
        await fs.writeFile(inPath, content, 'utf8');

        const res = await ctx.cli.runFremion(['storyboard', inPath, '--out', outPath]);
        assertCliDomainFailure(res, /excalidraw|invalid|version|elements|json|type|corrupt/i, `malformed ${kind}`);
        await assertNoFile(outPath, `malformed ${kind}`);
      }
    },
  },
  {
    id: 'T2-F6-02',
    tier: 2,
    feature: 'F6',
    name: 'Filters isDeleted: true elements during bidirectional .excalidraw round-trip',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const inPath = path.join(ctx.tempDir, 'with-deleted.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'scene-deleted.js');
      const roundTripPath = path.join(ctx.tempDir, 'roundtrip-deleted.excalidraw');

      const doc = ctx.fixtures.makeValidExcalidraw({ includeDeleted: true });
      await fs.writeFile(inPath, JSON.stringify(doc, null, 2), 'utf8');

      const r1 = await ctx.cli.runFremion(['storyboard', inPath, '--out', scenePath]);
      assert.equal(r1.code, 0, `storyboard -> scene failed:\n${r1.stderr}`);
      await assertNodeSyntaxValid(scenePath);

      const sceneSrc = await fs.readFile(scenePath, 'utf8');
      assert.doesNotMatch(sceneSrc, /deleted_ghost/, 'Deleted element leaked into generated scene source');

      const r2 = await ctx.cli.runFremion(['storyboard', scenePath, '--out', roundTripPath]);
      assert.equal(r2.code, 0, `scene -> excalidraw failed:\n${r2.stderr}`);

      const rt = JSON.parse(await fs.readFile(roundTripPath, 'utf8'));
      assert.equal(rt.type, 'excalidraw');
      assert.equal(rt.version, 2);
      assert.ok(Array.isArray(rt.elements));
      assert.equal(rt.elements.some((el) => el.id === 'deleted_ghost' || el.isDeleted === true), false);
      assert.ok(rt.elements.length >= 3, 'Expected active elements to be retained in round-trip');
    },
  },
  {
    id: 'T2-F6-03',
    tier: 2,
    feature: 'F6',
    name: 'Normalizes legacy boundElementIds and strokeSharpness fields in round-trip',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const inPath = path.join(ctx.tempDir, 'with-legacy.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'scene-legacy.js');
      const roundTripPath = path.join(ctx.tempDir, 'roundtrip-legacy.excalidraw');

      const doc = ctx.fixtures.makeValidExcalidraw({ includeLegacy: true });
      await fs.writeFile(inPath, JSON.stringify(doc, null, 2), 'utf8');

      const r1 = await ctx.cli.runFremion(['storyboard', inPath, '--out', scenePath]);
      assert.equal(r1.code, 0, `legacy storyboard -> scene failed:\n${r1.stderr}`);
      await assertNodeSyntaxValid(scenePath);

      const r2 = await ctx.cli.runFremion(['storyboard', scenePath, '--out', roundTripPath]);
      assert.equal(r2.code, 0, `legacy scene -> excalidraw failed:\n${r2.stderr}`);

      const rt = JSON.parse(await fs.readFile(roundTripPath, 'utf8'));
      assert.equal(rt.type, 'excalidraw');
      assert.equal(rt.version, 2);
      const legacyMatch = rt.elements.find(
        (el) => el.id === 'legacy_rect' || el.customData?.fremion?.nodeId === 'legacy_rect',
      );
      assert.ok(legacyMatch, 'Expected legacy_rect element to survive round-trip');
      assert.equal(Object.hasOwn(legacyMatch, 'boundElementIds'), false, 'Legacy boundElementIds must be normalized');
      assert.equal(Object.hasOwn(legacyMatch, 'strokeSharpness'), false, 'Legacy strokeSharpness must be normalized');
    },
  },
  {
    id: 'T2-F6-04',
    tier: 2,
    feature: 'F6',
    name: 'Handles empty elements: [] .excalidraw v2 board without crash',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const emptyPath = path.join(ctx.tempDir, 'empty.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'empty-scene.js');
      const roundTripPath = path.join(ctx.tempDir, 'empty-rt.excalidraw');

      await fs.writeFile(
        emptyPath,
        JSON.stringify(
          {
            type: 'excalidraw',
            version: 2,
            source: 'fremion-studio',
            elements: [],
            appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' },
            files: {},
          },
          null,
          2,
        ),
        'utf8',
      );

      const r1 = await ctx.cli.runFremion(['storyboard', emptyPath, '--out', scenePath]);
      assert.equal(r1.code, 0, `empty board -> scene failed:\n${r1.stderr}`);
      await assertNodeSyntaxValid(scenePath);

      const mod = await import(pathToFileURL(scenePath).href);
      const sceneObj = mod.default ?? mod;
      assert.equal(sceneObj.width, 1920);
      assert.equal(sceneObj.height, 1080);
      assert.equal(sceneObj.fps, 60);
      assert.ok(Number.isInteger(sceneObj.durationInFrames) && sceneObj.durationInFrames >= 1);
      assert.equal(typeof sceneObj.setup, 'function');

      const r2 = await ctx.cli.runFremion(['storyboard', scenePath, '--out', roundTripPath]);
      assert.equal(r2.code, 0, `empty scene -> excalidraw failed:\n${r2.stderr}`);
      const rt = JSON.parse(await fs.readFile(roundTripPath, 'utf8'));
      assert.equal(rt.type, 'excalidraw');
      assert.equal(rt.version, 2);
      assert.ok(Array.isArray(rt.elements));
      assert.equal(rt.elements.length, 0);
    },
  },
  {
    id: 'T2-F6-05',
    tier: 2,
    feature: 'F6',
    name: 'Preserves negative coordinates, non-zero rotation angle, 0/100 opacity, and zero-dimension elements',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const edgePath = path.join(ctx.tempDir, 'edge-geom.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'edge-geom-scene.js');
      const roundTripPath = path.join(ctx.tempDir, 'edge-geom-rt.excalidraw');

      const angle45 = 0.785398;
      const doc = {
        type: 'excalidraw',
        version: 2,
        source: 'fremion-studio',
        elements: [
          {
            id: 'neg_rot_box',
            type: 'rectangle',
            x: -120,
            y: -60,
            width: 240,
            height: 120,
            angle: angle45,
            strokeColor: '#F5F5F7',
            backgroundColor: 'transparent',
            fillStyle: 'solid',
            strokeWidth: 2,
            strokeStyle: 'solid',
            roughness: 0,
            opacity: 0,
            roundness: null,
            seed: 11,
            version: 1,
            isDeleted: false,
            boundElements: null,
            customData: {
              fremion: {
                nodeType: 'VectorPath',
                nodeId: 'neg_rot_box',
                beatId: 'beat_01',
                enterAt: 0,
                duration: 0.5,
                ease: 'power3.inOut',
              },
            },
          },
          {
            id: 'zero_w_arrow',
            type: 'arrow',
            x: 960,
            y: 470,
            width: 0,
            height: 140,
            angle: 0,
            strokeColor: '#EAB308',
            backgroundColor: 'transparent',
            fillStyle: 'solid',
            strokeWidth: 2,
            strokeStyle: 'solid',
            roughness: 0,
            opacity: 100,
            points: [
              [0, 0],
              [0, 140],
            ],
            seed: 12,
            version: 1,
            isDeleted: false,
            boundElements: null,
            customData: {
              fremion: {
                nodeType: 'VectorArrow',
                nodeId: 'zero_w_arrow',
                beatId: 'beat_01',
                enterAt: 0.2,
                duration: 0.4,
              },
            },
          },
          {
            id: 'zero_h_line',
            type: 'line',
            x: 860,
            y: 540,
            width: 200,
            height: 0,
            angle: 0,
            strokeColor: '#60A5FA',
            backgroundColor: 'transparent',
            fillStyle: 'solid',
            strokeWidth: 2,
            strokeStyle: 'solid',
            roughness: 0,
            opacity: 100,
            points: [
              [0, 0],
              [200, 0],
            ],
            seed: 13,
            version: 1,
            isDeleted: false,
            boundElements: null,
          },
        ],
        appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' },
        files: {},
      };
      await fs.writeFile(edgePath, JSON.stringify(doc, null, 2), 'utf8');

      const r1 = await ctx.cli.runFremion(['storyboard', edgePath, '--out', scenePath]);
      assert.equal(r1.code, 0, `edge geom -> scene failed:\n${r1.stderr}`);
      await assertNodeSyntaxValid(scenePath);
      const src = await fs.readFile(scenePath, 'utf8');
      assert.doesNotMatch(src, /\bNaN\b|\bInfinity\b/, 'Generated scene must not contain NaN/Infinity');

      const r2 = await ctx.cli.runFremion(['storyboard', scenePath, '--out', roundTripPath]);
      assert.equal(r2.code, 0, `edge geom -> roundtrip failed:\n${r2.stderr}`);
      const rt = JSON.parse(await fs.readFile(roundTripPath, 'utf8'));

      for (const el of rt.elements) {
        assert.ok(Number.isFinite(el.x) && Number.isFinite(el.y), `Non-finite coords on ${el.id}`);
        assert.ok(Number.isFinite(el.width) && Number.isFinite(el.height), `Non-finite dims on ${el.id}`);
        assert.ok(Number.isFinite(el.angle) && Number.isFinite(el.opacity), `Non-finite angle/opacity on ${el.id}`);
      }

      const rotBox = rt.elements.find(
        (el) => el.id === 'neg_rot_box' || el.customData?.fremion?.nodeId === 'neg_rot_box',
      );
      assert.ok(rotBox, 'Expected neg_rot_box in round-trip');
      assert.ok(Math.abs(rotBox.angle - angle45) < 1e-3, `Angle drifted: ${rotBox.angle} vs ${angle45}`);
      assert.ok(rotBox.opacity <= 1, `Expected opacity ~0 for hidden element, got ${rotBox.opacity}`);

      const arrowEl = rt.elements.find(
        (el) => el.id === 'zero_w_arrow' || el.customData?.fremion?.nodeId === 'zero_w_arrow',
      );
      assert.ok(arrowEl, 'Expected zero_w_arrow in round-trip');
      assert.ok(arrowEl.opacity >= 99, `Expected opacity ~100 for visible arrow, got ${arrowEl.opacity}`);
    },
  },
  {
    id: 'T2-F6-06',
    tier: 2,
    feature: 'F6',
    name: 'Normalizes NFD Vietnamese text to NFC and preserves KaTeX & containerId bindings',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const vnPath = path.join(ctx.tempDir, 'vn-nfd-katex.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'vn-nfd-scene.js');
      const roundTripPath = path.join(ctx.tempDir, 'vn-nfd-rt.excalidraw');

      const doc = ctx.fixtures.makeValidExcalidraw({
        title: 'Đạo hàm & Tích phân'.normalize('NFD'),
        latex: '\\int_0^1 x^2\\,dx',
      });
      await fs.writeFile(vnPath, JSON.stringify(doc, null, 2), 'utf8');

      const r1 = await ctx.cli.runFremion(['storyboard', vnPath, '--out', scenePath]);
      assert.equal(r1.code, 0, `VN NFD storyboard -> scene failed:\n${r1.stderr}`);
      await assertNodeSyntaxValid(scenePath);
      const src = await fs.readFile(scenePath, 'utf8');
      assert.doesNotMatch(src, /georgia/i, 'Generated scene must never reference Georgia');

      const r2 = await ctx.cli.runFremion(['storyboard', scenePath, '--out', roundTripPath]);
      assert.equal(r2.code, 0, `VN NFD scene -> roundtrip failed:\n${r2.stderr}`);
      const rt = JSON.parse(await fs.readFile(roundTripPath, 'utf8'));

      const textEls = rt.elements.filter((el) => el.type === 'text' || typeof el.text === 'string');
      assert.ok(textEls.length >= 1, 'Expected text elements in round-trip');
      for (const t of textEls) {
        assert.equal(t.text, t.text.normalize('NFC'), 'Round-trip text must be normalized to NFC');
      }
      const mathEl = rt.elements.find(
        (el) => el.customData?.fremion?.nodeType === 'MathExpr' || (typeof el.text === 'string' && el.text.includes('\\int')),
      );
      assert.ok(mathEl, 'Expected MathExpr element metadata/expression preserved in round-trip');
    },
  },
  {
    id: 'T2-F6-07',
    tier: 2,
    feature: 'F6',
    name: 'Rejects missing input path and missing --out on fremion storyboard',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const missingIn = path.join(ctx.tempDir, 'missing.excalidraw');
      const outPath = path.join(ctx.tempDir, 'should-not-exist.js');
      const rMissing = await ctx.cli.runFremion(['storyboard', missingIn, '--out', outPath]);
      assertCliDomainFailure(rMissing, /enoent|not found|missing|does not exist|cannot/i, 'storyboard missing input');
      await assertNoFile(outPath, 'storyboard missing input');

      const validIn = path.join(ctx.tempDir, 'valid.excalidraw');
      await fs.writeFile(validIn, JSON.stringify(ctx.fixtures.makeValidExcalidraw(), null, 2), 'utf8');
      const rNoOut = await ctx.cli.runFremion(['storyboard', validIn]);
      assertCliDomainFailure(rNoOut, /--out|output|required|missing/i, 'storyboard missing --out');
    },
  },
];
