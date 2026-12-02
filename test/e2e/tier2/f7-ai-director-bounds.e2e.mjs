import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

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

export const tests = [
  {
    id: 'T2-F7-01',
    tier: 2,
    feature: 'F7',
    name: 'Rejects malformed JSON syntax and non-object brief.json inputs',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const cases = [
        ['broken.json', '{ "id": broken'],
        ['null.json', 'null'],
        ['array.json', '[]'],
      ];
      for (const [name, content] of cases) {
        const inPath = path.join(ctx.tempDir, name);
        const outPath = path.join(ctx.tempDir, `${name}.scene.js`);
        await fs.writeFile(inPath, content, 'utf8');
        const res = await ctx.cli.runFremion(['storyboard', inPath, '--out', outPath]);
        assertCliDomainFailure(res, /json|brief|object|invalid|syntax|parse/i, name);
        await assertNoFile(outPath, name);
      }
    },
  },
  {
    id: 'T2-F7-02',
    tier: 2,
    feature: 'F7',
    name: 'Rejects DirectorBrief with missing required fields or empty topic/narration script',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const variants = [
        ['no-id', (b) => { delete b.id; }],
        ['blank-title', (b) => { b.title = '   '; }],
        ['no-beats', (b) => { delete b.beats; }],
        ['empty-narration', (b) => { b.beats[0].narration = ''; }],
      ];

      for (const [label, mutate] of variants) {
        const brief = ctx.fixtures.makeDirectorBrief();
        mutate(brief);
        const inPath = path.join(ctx.tempDir, `brief-${label}.json`);
        const outPath = path.join(ctx.tempDir, `scene-${label}.js`);
        await fs.writeFile(inPath, JSON.stringify(brief, null, 2), 'utf8');

        const res = await ctx.cli.runFremion(['storyboard', inPath, '--out', outPath]);
        assertCliDomainFailure(res, /id|title|beats|narration|required|empty|invalid|brief/i, label);
        await assertNoFile(outPath, label);
      }
    },
  },
  {
    id: 'T2-F7-03',
    tier: 2,
    feature: 'F7',
    name: 'Rejects accent-color budget violations (> 2 accents or off-palette hex) in DirectorBrief',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const cases = [
        ['too-many-accents', ['#EAB308', '#60A5FA', '#F87171']],
        ['off-palette-neon', ['#FF00FF']],
      ];
      for (const [label, accentBudget] of cases) {
        const brief = ctx.fixtures.makeDirectorBrief({ accentBudget });
        const inPath = path.join(ctx.tempDir, `brief-${label}.json`);
        const outPath = path.join(ctx.tempDir, `scene-${label}.js`);
        await fs.writeFile(inPath, JSON.stringify(brief, null, 2), 'utf8');

        const res = await ctx.cli.runFremion(['storyboard', inPath, '--out', outPath]);
        assertCliDomainFailure(res, /accent|palette|budget|color|invalid/i, label);
        await assertNoFile(outPath, label);
      }
    },
  },
  {
    id: 'T2-F7-04',
    tier: 2,
    feature: 'F7',
    name: 'Rejects out-of-range canvas fps/width/height in DirectorBrief',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const cases = [
        ['fps-30', (b) => { b.fps = 30; }],
        ['dim-720p', (b) => { b.width = 1280; b.height = 720; }],
        ['negative-dims', (b) => { b.fps = 0; b.width = -1920; }],
      ];
      for (const [label, mutate] of cases) {
        const brief = ctx.fixtures.makeDirectorBrief();
        mutate(brief);
        const inPath = path.join(ctx.tempDir, `brief-${label}.json`);
        const outPath = path.join(ctx.tempDir, `scene-${label}.js`);
        await fs.writeFile(inPath, JSON.stringify(brief, null, 2), 'utf8');

        const res = await ctx.cli.runFremion(['storyboard', inPath, '--out', outPath]);
        assertCliDomainFailure(res, /fps|width|height|1920|1080|60|dimension|invalid/i, label);
        await assertNoFile(outPath, label);
      }
    },
  },
  {
    id: 'T2-F7-05',
    tier: 2,
    feature: 'F7',
    name: 'Rejects empty, negative, inverted, or overlapping beats in DirectorBrief',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const base = ctx.fixtures.makeDirectorBrief();
      const b0 = base.beats[0];
      const b1 = base.beats[1];

      const cases = [
        ['empty-beats', []],
        ['negative-start', [{ ...b0, start: -1, end: 2 }]],
        ['inverted-beat', [{ ...b0, start: 4, end: 2 }]],
        ['overlapping-beats', [{ ...b0, start: 0, end: 3.5 }, { ...b1, start: 2.5, end: 5 }]],
      ];

      for (const [label, beats] of cases) {
        const brief = ctx.fixtures.makeDirectorBrief({ beats });
        const inPath = path.join(ctx.tempDir, `brief-${label}.json`);
        const outPath = path.join(ctx.tempDir, `scene-${label}.js`);
        await fs.writeFile(inPath, JSON.stringify(brief, null, 2), 'utf8');

        const res = await ctx.cli.runFremion(['storyboard', inPath, '--out', outPath]);
        assertCliDomainFailure(res, /beat|start|end|overlap|order|duration|empty|invalid/i, label);
        await assertNoFile(outPath, label);
      }
    },
  },
  {
    id: 'T2-F7-06',
    tier: 2,
    feature: 'F7',
    name: 'Rejects static-hold > 8.0s / empty hookParadox / R5 out-of-scope anti-slop DirectorBrief',
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const slopBrief = ctx.fixtures.makeDirectorBrief({
        hookParadox: '',
        beats: [
          {
            id: 'beat_01',
            chapter: 'ch_01',
            start: 0,
            end: 12.0,
            narration: 'Static slide with no visual change for twelve seconds.',
            visualIntent: 'Static card hold',
            camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'card_1' },
            nodes: ['card_1'],
            sfx: [],
          },
        ],
      });
      slopBrief.domain = 'general-nle-3d-lut';

      const inPath = path.join(ctx.tempDir, 'brief-slop.json');
      const outPath = path.join(ctx.tempDir, 'scene-slop.js');
      await fs.writeFile(inPath, JSON.stringify(slopBrief, null, 2), 'utf8');

      const res = await ctx.cli.runFremion(['storyboard', inPath, '--out', outPath]);
      assertCliDomainFailure(res, /hook|domain|scope|hold|static|beat|sfx|duration|slop|invalid/i, 'anti-slop brief');
      await assertNoFile(outPath, 'anti-slop brief');
    },
  },
  {
    id: 'T2-F7-07',
    tier: 2,
    feature: 'F7',
    name: 'Accepts minimal valid boundary brief (monochrome accentBudget: [], single 2.0s NFC beat) and passes audit',
    timeoutMs: 90_000,
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const minBrief = ctx.fixtures.makeDirectorBrief({
        language: 'vi',
        accentBudget: [],
        chapters: [{ id: 'ch_01', title: 'ĐỊNH LÝ', startSec: 0 }],
        beats: [
          {
            id: 'beat_01',
            chapter: 'ch_01',
            start: 0,
            end: 2.0,
            narration: 'Đạo hàm tức thời bằng giới hạn thương số sai phân.',
            visualIntent: "Monochrome centered equation f'(x) over #060608",
            camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'eq_1' },
            nodes: ['eq_1'],
            sfx: ['chime'],
          },
        ],
      });

      const inPath = path.join(ctx.tempDir, 'brief-min.json');
      const sceneOut = path.join(ctx.tempDir, 'scene-min.js');
      const reportOut = path.join(ctx.tempDir, 'audit-min.json');
      await fs.writeFile(inPath, JSON.stringify(minBrief, null, 2), 'utf8');

      const rBuild = await ctx.cli.runFremion(['storyboard', inPath, '--out', sceneOut]);
      assert.equal(rBuild.code, 0, `minimal brief storyboard failed:\n${rBuild.stderr}`);

      await execFileAsync(process.execPath, ['--check', sceneOut], { windowsHide: true });
      const src = await fs.readFile(sceneOut, 'utf8');
      assert.doesNotMatch(src, /georgia/i);
      assert.doesNotMatch(src, /Math\.random\s*\(/);

      const rAudit = await ctx.cli.runFremion(['audit', sceneOut, '--out', reportOut]);
      assert.equal(rAudit.code, 0, `minimal brief audit failed:\n${rAudit.stderr}\n${rAudit.stdout}`);
      const report = JSON.parse(await fs.readFile(reportOut, 'utf8'));
      assert.equal(report.passed, true);
    },
  },
];
