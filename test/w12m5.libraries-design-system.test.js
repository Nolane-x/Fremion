/**
 * W12-M5 (ADR-059): Pure-Node unit tests for:
 * - System 2: AssetIndexStore (metadata parser PNG/WAV/SVG, dedup SHA-256, import/move/rename/delete, usage, health audit, relink, security)
 * - System 9: ComponentStore (8 built-ins, project/personal CRUD, variants, insert with componentRef, propagation preserving localOverrides, detach, dependencies)
 * - System 10: DesignSystemStore + browser-safe design-tokens-eval.js (zero node:*, banned font rejection, themes, inheritance cycles, _initialState persistence, localOverrides preservation, auditStyleConsistency)
 * - Recursive static hygiene check for new W12-M5 UI & sidecar modules
 *
 * CI job: `unit-matrix` (NO startStudioServer, NO Chrome, NO FFmpeg).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { AssetIndexStore, parseMediaMetadata } from '../src/studio/w12/asset-index-store.js';
import { ComponentStore, BUILTIN_COMPONENTS } from '../src/studio/w12/component-store.js';
import { DesignSystemStore } from '../src/studio/w12/design-system-store.js';
import {
  DESIGN_SYSTEM_SCHEMA,
  createDefaultDesignSystem,
  validateDesignSystemDoc,
  resolveTokenRef,
  resolveStyle,
  auditPaletteRestraint,
  applyDesignSystemSidecar,
  auditStyleConsistency,
  computeContrastRatio,
} from '../src/studio/w12/sidecars/design-tokens-eval.js';
import { validateContentSidecar } from '../src/studio/content-sidecar.js';
import { canonicalizePath } from '../src/studio/w12/path-guard.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function makeTinyPng(width = 32, height = 18) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const crc = Buffer.alloc(4);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc]);
}

function makeTinyWav({ sampleRate = 48000, channels = 2, durationSec = 0.5 } = {}) {
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const numSamples = Math.round(sampleRate * durationSec);
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

async function createTempWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m5-unit-'));
  const projDir = path.join(root, 'projects', 'alpha');
  const proj2Dir = path.join(root, 'projects', 'beta');
  const assetsDir = path.join(root, 'assets');
  await fs.mkdir(projDir, { recursive: true });
  await fs.mkdir(proj2Dir, { recursive: true });
  await fs.mkdir(assetsDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'fremion.project.json'), JSON.stringify({ schema: 'fremion.project/v1', seq: 1, projectId: 'alpha' }));
  await fs.writeFile(path.join(proj2Dir, 'fremion.project.json'), JSON.stringify({ schema: 'fremion.project/v1', seq: 1, projectId: 'beta' }));
  await fs.writeFile(path.join(assetsDir, 'manifest.json'), JSON.stringify({
    version: 1,
    assets: [
      { id: 'icon/star', path: 'assets/icons/star.svg', category: 'icon', mimeType: 'image/svg+xml', sha256: 'abc123shared', bytes: 120 },
    ],
  }));
  return { root, projDir, proj2Dir, assetsDir };
}

describe('W12-M5 System 2: AssetIndexStore', () => {
  it('parses PNG, SVG, and WAV binary/text metadata accurately without external deps', () => {
    const pngMeta = parseMediaMetadata(makeTinyPng(640, 360), 'sample.png');
    assert.equal(pngMeta.width, 640);
    assert.equal(pngMeta.height, 360);
    assert.equal(pngMeta.aspectRatio, 1.778);
    assert.equal(pngMeta.format, 'png');

    const svgMeta = parseMediaMetadata(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><rect width="240" height="120"/></svg>'), 'icon.svg');
    assert.equal(svgMeta.width, 240);
    assert.equal(svgMeta.height, 120);
    assert.equal(svgMeta.aspectRatio, 2);

    const wavMeta = parseMediaMetadata(makeTinyWav({ sampleRate: 48000, channels: 2, durationSec: 1.25 }), 'sfx.wav');
    assert.equal(wavMeta.sampleRate, 48000);
    assert.equal(wavMeta.channels, 2);
    assert.equal(wavMeta.durationSec, 1.25);
  });

  it('imports with SHA-256 dedup, sanitizes SVG, tracks usage, audits health, relinks safely, and enforces containment', async () => {
    const ws = await createTempWorkspace();
    const store = new AssetIndexStore({
      workspaceRoot: ws.root,
      projectsRoot: path.join(ws.root, 'projects'),
      assetsRoot: ws.assetsDir,
    });
    const scope = { projectId: 'alpha' };

    try {
      // Import safe SVG
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#EAB308"/></svg>';
      const imp1 = await store.importAsset(scope, { filename: 'badge.svg', text: svgText, folder: 'graphics', tags: ['editorial'] });
      assert.equal(imp1.deduplicated, false);
      assert.equal(imp1.asset.width, 100);
      assert.equal(imp1.asset.height, 50);

      // Re-importing identical bytes deduplicates
      const imp2 = await store.importAsset(scope, { filename: 'badge_dup.svg', text: svgText });
      assert.equal(imp2.deduplicated, true);
      assert.equal(imp2.asset.relPath, imp1.asset.relPath);

      // forceCopy bypasses dedup
      const imp3 = await store.importAsset(scope, { filename: 'badge_copy.svg', text: svgText, forceCopy: true });
      assert.equal(imp3.deduplicated, false);
      assert.notEqual(imp3.asset.relPath, imp1.asset.relPath);

      // Import PNG & verify invalid magic bytes rejected
      const pngBuf = makeTinyPng(192, 108);
      const pngRes = await store.importAsset(scope, { filename: 'thumb.png', dataBase64: pngBuf.toString('base64') });
      assert.equal(pngRes.asset.width, 192);
      await assert.rejects(() => store.importAsset(scope, { filename: 'fake.png', text: 'not a png' }), /magic bytes/i);

      // Malicious SVG rejected
      await assert.rejects(
        () => store.importAsset(scope, { filename: 'bad.svg', text: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' }),
        /script|disallowed|rejected|unsafe/i,
      );

      // Update metadata: favorite + tags + If-Match conflict
      const upd = await store.updateAsset(scope, imp1.asset.id, { favorite: true, tags: ['gold', 'ui'], collection: 'Brand' });
      assert.equal(upd.favorite, true);
      await assert.rejects(
        () => store.updateAsset(scope, imp1.asset.id, { favorite: false }, { expectedSeq: upd.seq + 99 }),
        /conflict/i,
      );

      // Create scene referencing badge.svg + one missing asset
      const sceneFile = path.join(ws.projDir, 'scene.js');
      await fs.writeFile(sceneFile, `const a = '${imp1.asset.relPath}';\nconst b = 'media/missing.png';\n`);
      const sidecarFile = path.join(ws.projDir, 'scene.content.json');
      await fs.writeFile(sidecarFile, JSON.stringify({ addedNodes: [{ id: 'n1', kind: 'svg', src: imp1.asset.relPath }] }, null, 2));

      // Usage tracker finds both JS and content.json refs
      const usage = await store.trackUsage(scope);
      assert.ok((usage.usage[imp1.asset.relPath] || []).length >= 2);

      // Health audit finds missing, duplicate, and unused
      const audit = await store.auditHealth(scope);
      assert.equal(audit.ok, false);
      assert.equal(audit.missing.length, 1);
      assert.equal(audit.missing[0].ref, 'media/missing.png');
      assert.ok(audit.duplicates.length >= 1);
      assert.ok(audit.unused.some((u) => u.relPath === pngRes.asset.relPath));

      // Relink updates scene.js & content.json without touching fremion.project.json
      const projJsonBefore = await fs.readFile(path.join(ws.projDir, 'fremion.project.json'), 'utf8');
      const relinkRes = await store.relinkAsset(scope, { oldRef: imp1.asset.relPath, newRef: 'media/renamed_badge.svg' });
      assert.ok(relinkRes.totalReplacements >= 2);
      const projJsonAfter = await fs.readFile(path.join(ws.projDir, 'fremion.project.json'), 'utf8');
      assert.equal(projJsonAfter, projJsonBefore);
      const parsedSidecar = JSON.parse(await fs.readFile(sidecarFile, 'utf8'));
      assert.equal(parsedSidecar.addedNodes[0].src, 'media/renamed_badge.svg');

      // Relink back so rename/move/delete test cleanly
      await store.relinkAsset(scope, { oldRef: 'media/renamed_badge.svg', newRef: imp1.asset.relPath });

      // Cannot delete in-use asset without force
      await assert.rejects(() => store.deleteAsset(scope, { relPath: imp1.asset.relPath }), /referenced/i);
      // Cannot delete shared offline asset
      await assert.rejects(() => store.deleteAsset(scope, { relPath: 'assets/icons/star.svg' }), /shared/i);

      // Rename updates references cleanly
      const ren = await store.renameAsset(scope, { relPath: imp1.asset.relPath, newName: 'badge_v2.svg' });
      assert.equal(ren.newRelPath, 'media/graphics/badge_v2.svg');
      assert.ok((await fs.readFile(sceneFile, 'utf8')).includes('media/graphics/badge_v2.svg'));

      // Move updates folder & references
      const mov = await store.moveAsset(scope, { relPath: ren.newRelPath, targetFolder: 'icons' });
      assert.equal(mov.newRelPath, 'media/icons/badge_v2.svg');

      // Delete unused asset succeeds
      const del = await store.deleteAsset(scope, { relPath: pngRes.asset.relPath });
      assert.equal(del.deleted, true);

      // Path traversal / protected segment rejection
      await assert.rejects(() => store.importAsset(scope, { filename: '../escape.svg', text: svgText }), /invalid|forbidden|illegal/i);
      await assert.rejects(() => store.deleteAsset(scope, { relPath: 'fremion.project.json' }), /protected/i);
      await assert.rejects(() => store.deleteAsset(scope, { relPath: '.fremion/journal.ndjson' }), /protected/i);

      // Hardlink rejection
      const hlTarget = path.join(ws.projDir, 'media', 'hl_src.svg');
      const hlLink = path.join(ws.projDir, 'media', 'hl_link.svg');
      await fs.writeFile(hlTarget, svgText);
      let hardlinkCreated = false;
      try {
        await fs.link(hlTarget, hlLink);
        hardlinkCreated = true;
      } catch {
        // platform may disallow
      }
      if (hardlinkCreated) {
        await assert.rejects(() => store.deleteAsset(scope, { relPath: 'media/hl_link.svg' }), /hardlink/i);
      }

      // Regression: /__scene_dir/media/... & /assets/... usage dedup + rewrite on rename/move/relink
      const prefixedSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>';
      const impPref = await store.importAsset(scope, { filename: 'prefixed.svg', text: prefixedSvg });
      await fs.writeFile(
        sidecarFile,
        JSON.stringify({ addedNodes: [{ id: 'n_pref', kind: 'svg', src: `/__scene_dir/${impPref.asset.relPath}` }] }, null, 2),
      );
      await fs.writeFile(sceneFile, `const p = '/__scene_dir/${impPref.asset.relPath}';\nconst s = '/assets/icons/star.svg';\n`);
      const prefUsage = await store.trackUsage(scope);
      assert.equal((prefUsage.usage[impPref.asset.relPath] || []).length, 2, 'Each line referencing /__scene_dir/media/... must be counted once (no regex double-counting)');
      const prefRen = await store.renameAsset(scope, { relPath: impPref.asset.relPath, newName: 'prefixed_v2.svg' });
      const sidecarAfterPrefRen = JSON.parse(await fs.readFile(sidecarFile, 'utf8'));
      assert.equal(sidecarAfterPrefRen.addedNodes[0].src, `/__scene_dir/${prefRen.newRelPath}`);
      assert.ok((await fs.readFile(sceneFile, 'utf8')).includes(`'/__scene_dir/${prefRen.newRelPath}'`));
      const prefMov = await store.moveAsset(scope, { relPath: prefRen.newRelPath, targetFolder: 'moved' });
      const sidecarAfterPrefMov = JSON.parse(await fs.readFile(sidecarFile, 'utf8'));
      assert.equal(sidecarAfterPrefMov.addedNodes[0].src, `/__scene_dir/${prefMov.newRelPath}`);

      // Regression: Vietnamese filename with space can be updated (favorite/tags/folder)
      const viSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32"/></svg>';
      const impVi = await store.importAsset(scope, { filename: 'hình ảnh mẫu.svg', text: viSvg });
      const updVi = await store.updateAsset(scope, impVi.asset.id, { favorite: true, tags: ['việt'] });
      assert.equal(updVi.favorite, true);

      // Regression: replace/delete/rename/move strictly refuse engine scripts, sidecars, and case-variant assets/
      await assert.rejects(() => store.replaceAsset(scope, { relPath: 'scene.js', text: '// hack' }), /outside media\/|non-media|protected/i);
      await assert.rejects(() => store.replaceAsset(scope, { relPath: 'scene.content.json', text: '{}' }), /outside media\/|protected|non-media/i);
      await assert.rejects(() => store.deleteAsset(scope, { relPath: 'scene.js', force: true }), /outside media\/|non-media|protected/i);
      await assert.rejects(() => store.deleteAsset(scope, { relPath: 'ASSETS/icons/star.svg', force: true }), /shared/i);
      await assert.rejects(() => store.moveAsset(scope, { relPath: 'scene.js', targetFolder: 'oops' }), /outside media\/|non-media|protected/i);
      await assert.rejects(() => store.renameAsset(scope, { relPath: impVi.asset.relPath, newName: 'evil.js' }), /cannot change asset extension|unsupported extension/i);

      // C1: reject dot/empty segments & enforce strict media/ containment on all mutable ops
      for (const badPath of ['./assets/icons/star.svg', './assets/manifest.json', './/ASSETS/keep.svg', 'media//dup.svg', 'media/./dot.svg']) {
        await assert.rejects(() => store.replaceAsset(scope, { relPath: badPath, text: svgText }), (err) => err.statusCode === 403, `replaceAsset must 403 for ${badPath}`);
        await assert.rejects(() => store.renameAsset(scope, { relPath: badPath, newName: 'x.svg' }), (err) => err.statusCode === 403, `renameAsset must 403 for ${badPath}`);
        await assert.rejects(() => store.moveAsset(scope, { relPath: badPath, targetFolder: 'sub' }), (err) => err.statusCode === 403, `moveAsset must 403 for ${badPath}`);
        await assert.rejects(() => store.deleteAsset(scope, { relPath: badPath, force: true }), (err) => err.statusCode === 403, `deleteAsset must 403 for ${badPath}`);
      }

      // C2: reject JS metacharacters/quotes in rename/relink/import
      for (const badName of ["a'b.svg", 'a"b.svg', 'a`b.svg', 'a;b.svg', 'a(b).svg', 'a+b.svg', 'a{b}.svg', 'a$b.svg']) {
        await assert.rejects(() => store.importAsset(scope, { filename: badName, text: svgText }), (err) => err.statusCode === 400, `importAsset must reject ${badName}`);
        await assert.rejects(() => store.renameAsset(scope, { relPath: impVi.asset.relPath, newName: badName }), (err) => err.statusCode === 400, `renameAsset must reject ${badName}`);
      }
      await assert.rejects(() => store.relinkAsset(scope, { oldRef: impVi.asset.relPath, newRef: "media/x';alert(1);//.svg" }), (err) => err.statusCode === 400);

      // C3: real magic-byte checks for .mp4, .webm, .mp3, .woff2 + disallow cross-extension rename
      await assert.rejects(() => store.importAsset(scope, { filename: 'bad.mp4', text: 'not an mp4 file' }), /MP4 magic bytes/i);
      const fakeMp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)]);
      assert.equal((await store.importAsset(scope, { filename: 'ok.mp4', dataBase64: fakeMp4.toString('base64') })).deduplicated, false);
      await assert.rejects(() => store.importAsset(scope, { filename: 'bad.webm', text: 'nope' }), /WebM magic bytes/i);
      const okWebm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04]);
      assert.equal((await store.importAsset(scope, { filename: 'ok.webm', dataBase64: okWebm.toString('base64') })).deduplicated, false);
      await assert.rejects(() => store.importAsset(scope, { filename: 'bad.mp3', text: 'nope' }), /MP3 magic bytes/i);
      const okMp3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      assert.equal((await store.importAsset(scope, { filename: 'ok.mp3', dataBase64: okMp3.toString('base64') })).deduplicated, false);
      const okMp3Sync = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00]);
      assert.equal((await store.importAsset(scope, { filename: 'ok_sync.mp3', dataBase64: okMp3Sync.toString('base64') })).deduplicated, false);
      await assert.rejects(() => store.importAsset(scope, { filename: 'bad.woff2', text: 'nope' }), /WOFF2 magic bytes/i);
      const okWoff2 = Buffer.from('wOF2\x00\x01\x00\x00');
      assert.equal((await store.importAsset(scope, { filename: 'ok.woff2', dataBase64: okWoff2.toString('base64') })).deduplicated, false);
      await assert.rejects(() => store.renameAsset(scope, { relPath: impVi.asset.relPath, newName: 'switched.png' }), (err) => err.statusCode === 400);

      // C4: package.json / package-lock.json strictly rejected HTTP 403 even on standalone roots
      await fs.writeFile(path.join(ws.root, 'package.json'), '{"name":"test"}');
      await fs.writeFile(path.join(ws.root, 'package-lock.json'), '{}');
      const standaloneScene = path.join(ws.root, 'standalone.js');
      await fs.writeFile(standaloneScene, 'export default {};');
      const standaloneScope = { scenePath: standaloneScene };
      await assert.rejects(() => store.deleteAsset(standaloneScope, { relPath: 'package.json', force: true }), (err) => err.statusCode === 403);
      await assert.rejects(() => store.deleteAsset(standaloneScope, { relPath: 'package-lock.json', force: true }), (err) => err.statusCode === 403);
      await assert.rejects(() => store.replaceAsset(standaloneScope, { relPath: 'package.json', text: '{}' }), (err) => err.statusCode === 403);

      // M1: standalone workspace root must NOT scan assets/ as scope: 'project'
      await fs.mkdir(path.join(ws.assetsDir, 'icons'), { recursive: true });
      await fs.writeFile(path.join(ws.assetsDir, 'icons', 'star.svg'), svgText);
      const standaloneList = await store.listAssets(standaloneScope);
      assert.equal(standaloneList.assets.some((a) => a.scope === 'project' && a.relPath.startsWith('assets/')), false);

      // M2: relinkAsset validates extension & verifies shared assets/ target exists in manifest.json
      await assert.rejects(() => store.relinkAsset(scope, { oldRef: impVi.asset.relPath, newRef: 'media/evil.js' }), (err) => err.statusCode === 400);
      await assert.rejects(() => store.relinkAsset(scope, { oldRef: impVi.asset.relPath, newRef: 'assets/icons/does-not-exist.svg' }), (err) => err.statusCode === 404);

      // H7: renameAsset rolls back disk state if reference file is malformed JSON
      const badJsonPath = path.join(ws.projDir, 'broken.content.json');
      await fs.writeFile(badJsonPath, `{ "src": "${impVi.asset.relPath}", BROKEN`);
      const oldAbsVi = path.join(ws.projDir, impVi.asset.relPath);
      await assert.rejects(() => store.renameAsset(scope, { relPath: impVi.asset.relPath, newName: 'should_rollback.svg' }), /Invalid JSON/i);
      assert.equal(fsSync.existsSync(oldAbsVi), true, 'Original asset must still exist after failed rename');
      await fs.unlink(badJsonPath);

      // L1: COM0/LPT0/CONIN$/CONOUT$/CLOCK$ rejected
      for (const reserved of ['COM0.svg', 'LPT0.svg', 'CONIN$.svg', 'CONOUT$.svg', 'CLOCK$.svg']) {
        await assert.rejects(() => store.importAsset(scope, { filename: reserved, text: svgText }), (err) => err.statusCode === 400 || err.statusCode === 403);
      }

      // L2: PNG dimension cap (> 32768) & base64 pre-decode size cap
      const hugeDimMeta = parseMediaMetadata(makeTinyPng(50000, 100), 'huge.png');
      assert.equal(hugeDimMeta.width, null);
      const hugeB64 = 'A'.repeat(Math.ceil((10 * 1024 * 1024 * 4) / 3) + 200);
      await assert.rejects(() => store.importAsset(scope, { filename: 'giant.png', dataBase64: hugeB64 }), (err) => err.statusCode === 413);

      // L3: exceed tag cap (> 24) fails cleanly with 400
      const tooManyTags = Array.from({ length: 25 }, (_, i) => `t${i}`);
      await assert.rejects(() => store.updateAsset(scope, impVi.asset.id, { tags: tooManyTags }), (err) => err.statusCode === 400);

      // C4: .fremion-library and assets excluded from _collectProjectScannableFiles
      await fs.mkdir(path.join(ws.projDir, '.fremion-library'), { recursive: true });
      await fs.writeFile(path.join(ws.projDir, '.fremion-library', 'leak.js'), `const x = '${impVi.asset.relPath}';`);
      await fs.mkdir(path.join(ws.projDir, 'assets'), { recursive: true });
      await fs.writeFile(path.join(ws.projDir, 'assets', 'leak.js'), `const x = '${impVi.asset.relPath}';`);
      const scannable = await store._collectProjectScannableFiles(ws.projDir);
      assert.equal(scannable.some((f) => f.toLowerCase().includes('.fremion-library')), false);
      assert.equal(scannable.some((f) => path.relative(ws.projDir, f).toLowerCase().startsWith('assets')), false);

      // Bug 1 regression: disk-scanned media files report folder relative to media/ (not "media/...")
      await fs.mkdir(path.join(ws.projDir, 'media', 'sub'), { recursive: true });
      await fs.writeFile(path.join(ws.projDir, 'media', 'disk_root.svg'), svgText);
      await fs.writeFile(path.join(ws.projDir, 'media', 'sub', 'disk_nested.svg'), svgText);
      const scannedList = await store._scanProjectMedia(ws.projDir);
      assert.equal(scannedList.find((a) => a.relPath === 'media/disk_root.svg')?.folder, '');
      assert.equal(scannedList.find((a) => a.relPath === 'media/sub/disk_nested.svg')?.folder, 'sub');

      // Bug 5 regression: partial reference-rewrite failure rolls back BOTH modified file 1 AND renamed asset file
      const refA = path.join(ws.projDir, 'a_ref.js');
      const refB = path.join(ws.projDir, 'b_ref.js');
      const rbTarget = 'media/disk_root.svg';
      const origRefContent = `const x = '${rbTarget}';\n`;
      await fs.writeFile(refA, origRefContent);
      await fs.writeFile(refB, origRefContent);
      const origWriteAtomic = store._writeAtomic.bind(store);
      let writeCount = 0;
      store._writeAtomic = async (filePath, data) => {
        if (canonicalizePath(filePath) === canonicalizePath(refB)) {
          writeCount += 1;
          throw new Error('simulated disk failure on second ref file');
        }
        return origWriteAtomic(filePath, data);
      };
      try {
        await assert.rejects(
          () => store.renameAsset(scope, { relPath: rbTarget, newName: 'disk_root_rb.svg' }),
          /simulated disk failure/,
        );
      } finally {
        store._writeAtomic = origWriteAtomic;
      }
      assert.equal(writeCount, 1);
      assert.equal(fsSync.existsSync(path.join(ws.projDir, rbTarget)), true, 'Asset file must be rolled back');
      assert.equal(fsSync.existsSync(path.join(ws.projDir, 'media/disk_root_rb.svg')), false);
      assert.equal(await fs.readFile(refA, 'utf8'), origRefContent, 'Already-rewritten ref file 1 must be rolled back');
      await fs.unlink(refA);
      await fs.unlink(refB);
    } finally {
      await fs.rm(ws.root, { recursive: true, force: true });
    }
  });
});

describe('W12-M5 System 9: ComponentStore', () => {
  it('provides 8 valid built-in presets aligned with content-sidecar.js schema', async () => {
    assert.equal(BUILTIN_COMPONENTS.length, 8);
    const ws = await createTempWorkspace();
    const store = new ComponentStore({ workspaceRoot: ws.root, projectsRoot: path.join(ws.root, 'projects'), assetsRoot: ws.assetsDir });
    try {
      for (const comp of BUILTIN_COMPONENTS) {
        const built = await store.buildInstanceNodeSpec({ projectId: 'alpha' }, comp.id, { nodeId: `node_${comp.id}` });
        // Must validate directly under content-sidecar.js!
        const validated = validateContentSidecar({ version: 1, addedNodes: [built.nodeSpec] });
        assert.equal(validated.addedNodes.length, 1);
        assert.equal(validated.addedNodes[0].meta.componentRef.componentId, comp.id);
      }
    } finally {
      await fs.rm(ws.root, { recursive: true, force: true });
    }
  });

  it('supports project/personal CRUD, variants, propagation preserving localOverrides, detach, and dependency check', async () => {
    const ws = await createTempWorkspace();
    const store = new ComponentStore({ workspaceRoot: ws.root, projectsRoot: path.join(ws.root, 'projects'), assetsRoot: ws.assetsDir });
    const scope = { projectId: 'alpha' };

    try {
      // Save custom project component
      const created = await store.saveComponent(scope, {
        id: 'hero_card',
        name: 'Hero Card',
        category: 'layout',
        rootSpec: { kind: 'text', text: 'Original Title', fontSize: 48, color: '#F5F5F7', x: 0, y: 0, enterAt: 0 },
        dependencies: { assets: ['media/missing_asset.png'], styles: ['display'] },
      });
      assert.equal(created.component.version, 1);

      // Personal library CRUD
      const personal = await store.saveComponent(scope, {
        id: 'my_note',
        name: 'My Note',
        scope: 'personal',
        rootSpec: { kind: 'text', text: 'Note', fontSize: 24, color: '#A1A1AA', x: 0, y: 0, enterAt: 0 },
      });
      assert.equal(personal.component.scope, 'personal');

      // Cannot delete built-in
      await assert.rejects(() => store.deleteComponent(scope, 'editorial_title'), /built-in/i);

      // Create variant
      const withVar = await store.createVariant(scope, 'hero_card', {
        id: 'amber',
        name: 'Amber Variant',
        propOverrides: { color: '#EAB308' },
      });
      assert.equal(withVar.component.version, 2);

      // Build two instances, one with local override on `text`
      const inst1 = await store.buildInstanceNodeSpec(scope, 'hero_card', {
        nodeId: 'inst_1',
        variantId: 'amber',
        overrides: { text: 'Custom Override Text' },
      });
      const inst2 = await store.buildInstanceNodeSpec(scope, 'hero_card', {
        nodeId: 'inst_2',
        variantId: 'amber',
      });
      assert.equal(inst1.nodeSpec.text, 'Custom Override Text');
      assert.equal(inst1.nodeSpec.color, '#EAB308');

      // Update master fontSize & text -> bump version to 3
      const updated = await store.updateComponent(scope, 'hero_card', {
        rootSpec: { kind: 'text', text: 'Master V3 Title', fontSize: 60, color: '#F5F5F7', x: 0, y: 0, enterAt: 0 },
      });
      assert.equal(updated.component.version, 3);

      // Propagate to both instances
      const prop = store.propagateToNodes(updated.component, [inst1.nodeSpec, inst2.nodeSpec]);
      assert.equal(prop.updatedCount, 2);
      // inst_1 keeps its local override `text`, while receiving master `fontSize: 60` & variant `color: '#EAB308'`!
      assert.equal(prop.nodes[0].text, 'Custom Override Text');
      assert.equal(prop.nodes[0].fontSize, 60);
      assert.equal(prop.nodes[0].color, '#EAB308');
      assert.equal(prop.nodes[0].meta.componentRef.version, 3);
      // inst_2 receives master `text` & `fontSize`
      assert.equal(prop.nodes[1].text, 'Master V3 Title');
      assert.equal(prop.nodes[1].fontSize, 60);

      // Detach inst_1
      const detached = store.detachNode(prop.nodes[0]);
      assert.equal(detached.detached, true);
      assert.equal(detached.node.meta.componentRef, undefined);

      // Dependency check reports missing asset & missing style
      const deps = await store.checkComponentDependencies(scope, 'hero_card', { styleIds: ['body'] });
      assert.equal(deps.ok, false);
      assert.deepEqual(deps.missingAssets, ['media/missing_asset.png']);
      assert.deepEqual(deps.missingStyles, ['display']);

      // Regression: traversal dependency & banned font rejected cleanly
      const travComp = await store.saveComponent(scope, {
        id: 'trav_comp',
        name: 'Traversal Test',
        rootSpec: { kind: 'text', text: 'Hi' },
        dependencies: { assets: ['../../../etc/passwd'], styles: [] },
      });
      const travDeps = await store.checkComponentDependencies(scope, travComp.component.id);
      assert.equal(travDeps.ok, false);
      assert.deepEqual(travDeps.missingAssets, ['../../../etc/passwd']);
      const bannedFont = ['G', 'eorgia'].join('');
      await assert.rejects(
        () => store.saveComponent(scope, { id: 'bad_font_cmp', name: 'Bad Font', rootSpec: { kind: 'text', text: 'Hi', fontFamily: bannedFont } }),
        /vietnamese|banned|georgia/i,
      );

      // H5: projectId validation rejects '.', trailing dot/space, NTFS ADS ':'
      for (const badPid of ['.', 'alpha.', 'alpha ', 'alpha:stream', 'alpha<bad>']) {
        await assert.rejects(() => store.listComponents({ projectId: badPid }), (err) => err.statusCode === 400 || err.statusCode === 403);
      }

      // H8: reject unknown rootSpec.kind, invalid version, banned font in variant/override, disallowed override key
      await assert.rejects(
        () => store.saveComponent(scope, { id: 'bad_kind', name: 'Bad Kind', rootSpec: { kind: 'nonexistent_script' } }),
        (err) => err.statusCode === 400,
      );
      await assert.rejects(
        () => store.saveComponent(scope, { id: 'bad_var_font', name: 'Bad Var Font', rootSpec: { kind: 'text', text: 'Hi' }, variants: [{ id: 'v1', name: 'V1', propOverrides: { fontFamily: bannedFont } }] }),
        (err) => err.statusCode === 400,
      );
      await assert.rejects(
        () => store.createVariant(scope, 'trav_comp', { id: 'v_bad', name: 'Bad', propOverrides: { fontFamily: bannedFont } }),
        (err) => err.statusCode === 400,
      );
      await assert.rejects(
        () => store.buildInstanceNodeSpec(scope, 'editorial_title', { overrides: { evilProp: 123 } }),
        (err) => err.statusCode === 400,
      );
      // H8 edge case: explicit empty overridableProps: [] must forbid ALL overrides
      await store.saveComponent(scope, {
        id: 'locked_cmp',
        name: 'Locked Component',
        rootSpec: { kind: 'text', text: 'Fixed' },
        overridableProps: [],
      });
      await assert.rejects(
        () => store.buildInstanceNodeSpec(scope, 'locked_cmp', { overrides: { text: 'Sneaky' } }),
        (err) => err.statusCode === 400,
      );
      assert.throws(
        () => validateContentSidecar({
          version: 1,
          addedNodes: [{ id: 'n1', kind: 'text', text: 'Hi', meta: { componentRef: { componentId: 'editorial_title', version: -999, variantId: null, localOverrides: {} } } }],
        }),
        (err) => err.statusCode === 400,
      );
      assert.throws(
        () => validateContentSidecar({
          version: 1,
          addedNodes: [{ id: 'n1', kind: 'text', text: 'Hi', meta: { componentRef: { componentId: 'editorial_title', version: 1, variantId: null, localOverrides: { fontSize: -5 } } } }],
        }),
        (err) => err.statusCode === 400,
      );

      // Delete custom component
      const del = await store.deleteComponent(scope, 'hero_card');
      assert.equal(del.deleted, true);
    } finally {
      await fs.rm(ws.root, { recursive: true, force: true });
    }
  });
});

describe('W12-M5 System 10: DesignSystemStore & browser-safe design-tokens-eval.js', () => {
  it('design-tokens-eval.js has zero node:* imports', async () => {
    const src = await fs.readFile(path.join(REPO_ROOT, 'src/studio/w12/sidecars/design-tokens-eval.js'), 'utf8');
    assert.equal(/from\s+['"]node:/.test(src), false, 'design-tokens-eval.js must remain 100% browser-safe');
    assert.equal(/\bMath\.random\s*\(/.test(src), false);
    assert.equal(/\bDate\.now\s*\(/.test(src), false);
  });

  it('rejects banned font family, inheritance cycles, and prototype pollution', () => {
    const bannedFont = ['G', 'eorgia'].join('');
    const doc = createDefaultDesignSystem(0);
    doc.textStyles.title.fontFamily = bannedFont;
    assert.throws(() => validateDesignSystemDoc(doc), /rejected|banned|vietnamese/i);

    const cyclic = createDefaultDesignSystem(0);
    cyclic.textStyles.a = { id: 'a', name: 'A', extends: 'b', fontSize: 20 };
    cyclic.textStyles.b = { id: 'b', name: 'B', extends: 'a', fontSize: 24 };
    assert.throws(() => validateDesignSystemDoc(cyclic), /circular/i);

    assert.throws(() => validateDesignSystemDoc(JSON.parse('{"__proto__":{"polluted":true}}')), /forbidden|unknown/i);
  });

  it('resolves tokens, inheritance, contrast ratios, applies to _initialState preserving localOverrides, and audits consistency', () => {
    const doc = createDefaultDesignSystem(1);
    assert.equal(resolveTokenRef(doc, '$accentPrimary'), '#EAB308');
    const resolvedSubtitle = resolveStyle(doc, 'subtitle', 'text');
    assert.equal(resolvedSubtitle.fontFamily, 'Be Vietnam Pro');
    assert.equal(resolvedSubtitle.fontSize, 32);
    assert.equal(resolvedSubtitle.color, '#A1A1AA');

    const ratio = computeContrastRatio('#F5F5F7', '#060608');
    assert.ok(ratio >= 18);
    assert.equal(auditPaletteRestraint(doc).ok, true);

    const titleNode = {
      id: 't1',
      text: 'Hello',
      fontSize: 24,
      color: '#123456',
      fill: null,
      _initialState: { fontSize: 24, color: '#123456', fill: null },
    };
    const deletedNode = {
      id: 't_del',
      text: 'Gone',
      fontSize: 12,
      color: '#000000',
      __fm_content_deleted: true,
      _initialState: { fontSize: 12, color: '#000000' },
    };
    doc.styleBindings.t1 = { styleId: 'title', kind: 'text', localOverrides: { fontSize: 72 } };
    doc.styleBindings.t_del = { styleId: 'title', kind: 'text', localOverrides: {} };

    const stage = { root: { id: 'root', children: [titleNode, deletedNode] } };
    const applied = applyDesignSystemSidecar(stage, doc);
    assert.equal(applied.appliedCount, 1);
    assert.equal(applied.skippedDeleted, 1);
    // Bound color propagated to both runtime prop AND _initialState without clobbering null fill
    assert.equal(titleNode.color, '#F5F5F7');
    assert.equal(titleNode._initialState.color, '#F5F5F7');
    assert.equal(titleNode.fill, null);
    // Local override preserved on both runtime prop AND _initialState
    assert.equal(titleNode.fontSize, 72);
    assert.equal(titleNode._initialState.fontSize, 72);
    // Deleted node untouched
    assert.equal(deletedNode.fontSize, 12);

    // Regression: auditPaletteRestraint flags > 2 chromatic accent hues
    const extraAccentDoc = createDefaultDesignSystem(1);
    extraAccentDoc.palette.accentPrimary = '#FF0000';
    extraAccentDoc.palette.accentSecondary = '#00FF00';
    extraAccentDoc.palette.accentTertiary = '#0044FF';
    const extraRestraint = auditPaletteRestraint(extraAccentDoc);
    assert.equal(extraRestraint.ok, false);
    assert.ok(extraRestraint.accentHueCount >= 3);
    assert.ok(extraRestraint.warnings.some((w) => w.code === 'too-many-accents'));

    // Consistency auditor flags off-palette node & non-scale font
    const extraNode = { id: 'off_node', text: 'Oops', fontSize: 37, color: '#FF00AA' };
    const mathNode = { id: 'eq_node', latex: 'x^2 + 1', color: '#FF00AA' };
    const hudNode = {
      id: 'hud_label',
      text: 'HUD',
      color: '#111111',
      _initialState: { color: '#111111' },
      invalidateBoundsCalled: 0,
      invalidateBounds() { this.invalidateBoundsCalled += 1; },
    };
    doc.styleBindings.hud_label = { styleId: 'title', kind: 'text', localOverrides: {} };
    const hudStage = { root: { id: 'root', children: [titleNode, extraNode, mathNode] }, hud: { id: 'hud', children: [hudNode] } };
    const appliedHud = applyDesignSystemSidecar(hudStage, doc);
    assert.equal(hudNode.color, '#F5F5F7', 'H3: stage.hud nodes must receive design system tokens');
    assert.ok(hudNode.invalidateBoundsCalled >= 1, 'H3: assignNodeProp must call invalidateBounds()');
    assert.ok(appliedHud.appliedCount >= 2);

    // M4: removing binding restores original _fmBaseStyleProps cleanly
    delete doc.styleBindings.hud_label;
    const restoredRes = applyDesignSystemSidecar(hudStage, doc);
    assert.equal(restoredRes.restoredCount, 1);
    assert.equal(hudNode.color, '#111111');
    assert.equal(hudNode._initialState.color, '#111111');
    assert.equal(hudNode._fmAppliedStyle, undefined);

    // H4: every node-level issue carries `kind` and MathExpr is classified as text
    const audit = auditStyleConsistency(hudStage, doc);
    assert.equal(audit.ok, false);
    assert.ok(audit.issues.some((i) => i.code === 'off-palette-color' && i.nodeId === 'off_node' && i.kind === 'text'));
    assert.ok(audit.issues.some((i) => i.code === 'non-scale-font-size' && i.nodeId === 'off_node' && i.kind === 'text'));
    assert.ok(audit.issues.some((i) => i.code === 'unstyled-node' && i.nodeId === 'eq_node' && i.kind === 'text'));
    for (const iss of audit.issues) {
      if (iss.nodeId) {
        assert.ok(iss.kind === 'text' || iss.kind === 'shape', `Audit issue ${iss.code} must include kind`);
      }
    }

    // M3: validateDesignSystemDoc rejects dangling styleId, invalid override color, nested __proto__
    const dangling = createDefaultDesignSystem(1);
    dangling.styleBindings.n1 = { styleId: 'nonexistent', kind: 'text', localOverrides: {} };
    assert.throws(() => validateDesignSystemDoc(dangling), /dangling/i);
    const badOvColor = createDefaultDesignSystem(1);
    badOvColor.styleBindings.n1 = { styleId: 'title', kind: 'text', localOverrides: { color: 'not-a-color' } };
    assert.throws(() => validateDesignSystemDoc(badOvColor), /invalid color/i);
    const nestedProto = createDefaultDesignSystem(1);
    nestedProto.styleBindings.n1 = { styleId: 'title', kind: 'text', localOverrides: JSON.parse('{"nested":{"__proto__":{"polluted":1}}}') };
    assert.throws(() => validateDesignSystemDoc(nestedProto), /forbidden/i);
  });

  it('persists themes, exports themes between projects, binds nodes, and enforces If-Match seq', async () => {
    const ws = await createTempWorkspace();
    const store = new DesignSystemStore({ workspaceRoot: ws.root, projectsRoot: path.join(ws.root, 'projects') });
    try {
      const created = await store.createTheme({ projectId: 'alpha' }, {
        id: 'obsidian-ruby',
        name: 'Obsidian Ruby',
        palette: { accentPrimary: '#F87171' },
        activate: true,
      });
      assert.equal(created.designSystem.activeThemeId, 'obsidian-ruby');
      assert.equal(created.designSystem.palette.accentPrimary, '#F87171');

      const dup = await store.duplicateTheme({ projectId: 'alpha' }, 'obsidian-ruby', { id: 'ruby-copy', name: 'Ruby Copy' });
      assert.equal(dup.theme.id, 'ruby-copy');

      const exported = await store.exportThemeToProject({ projectId: 'alpha' }, 'beta', 'obsidian-ruby');
      assert.equal(exported.targetProjectId, 'beta');
      const betaDoc = await store.load({ projectId: 'beta' });
      assert.ok(betaDoc.designSystem.themes.some((t) => t.id === 'obsidian-ruby'));

      // Bind & unbind
      const bound = await store.bindNodes({ projectId: 'alpha' }, { nodeIds: ['n1', 'n2'], styleId: 'title', kind: 'text', localOverrides: { fontSize: 55 } });
      assert.equal(bound.boundCount, 2);
      assert.equal(bound.designSystem.styleBindings.n1.localOverrides.fontSize, 55);

      const unbound = await store.unbindNode({ projectId: 'alpha' }, 'n2');
      assert.equal(unbound.unbound, true);
      assert.equal(unbound.designSystem.styleBindings.n2, undefined);

      // Cannot delete built-in theme
      await assert.rejects(() => store.deleteTheme({ projectId: 'alpha' }, 'obsidian-editorial'), /built-in/i);

      // If-Match seq conflict
      await assert.rejects(
        () => store.patch({ projectId: 'alpha' }, { name: 'Conflict' }, { expectedSeq: 0 }),
        /conflict/i,
      );

      // Delete custom theme falls back safely
      const del = await store.deleteTheme({ projectId: 'alpha' }, 'obsidian-ruby');
      assert.equal(del.deleted, true);
      assert.notEqual(del.designSystem.activeThemeId, 'obsidian-ruby');

      // H5: reject invalid projectId forms
      for (const badPid of ['.', 'beta.', 'beta ', 'beta:ads', 'beta*']) {
        await assert.rejects(() => store.load({ projectId: badPid }), (err) => err.statusCode === 400 || err.statusCode === 403);
        await assert.rejects(() => store.exportThemeToProject({ projectId: 'alpha' }, badPid, 'obsidian-editorial'), (err) => err.statusCode === 400 || err.statusCode === 403);
      }

      // H6: scene inside project prefers <projectDir>/design-system.json
      const sceneDirInProj = path.join(ws.projDir, 'scenes');
      await fs.mkdir(sceneDirInProj, { recursive: true });
      const resolvedProjDs = store._resolveFile({ scenePath: path.join(sceneDirInProj, 'ep1.js') });
      assert.equal(path.basename(resolvedProjDs), 'design-system.json');
      assert.equal(path.dirname(resolvedProjDs), canonicalizePath(ws.projDir));

      // M3: patching a built-in theme auto-forks cleanly instead of silently vanishing on switch
      await store.activateTheme({ projectId: 'beta' }, 'obsidian-editorial');
      const patchedBuiltIn = await store.patch({ projectId: 'beta' }, { palette: { accentPrimary: '#12AB34' } });
      assert.ok(patchedBuiltIn.forkedTheme, 'Patching built-in theme must auto-fork');
      assert.equal(patchedBuiltIn.forkedTheme.builtIn, false);
      assert.equal(patchedBuiltIn.designSystem.activeThemeId, patchedBuiltIn.forkedTheme.id);
      await store.activateTheme({ projectId: 'beta' }, 'obsidian-cobalt');
      await store.activateTheme({ projectId: 'beta' }, patchedBuiltIn.forkedTheme.id);
      const reloaded = await store.load({ projectId: 'beta' });
      assert.equal(reloaded.designSystem.palette.accentPrimary, '#12AB34');
    } finally {
      await fs.rm(ws.root, { recursive: true, force: true });
    }
  });

  it('wires designSystemSidecarSha256 cleanly in headless-renderer.js via sidecar-pipeline.js', async () => {
    const rendererSrc = await fs.readFile(path.join(REPO_ROOT, 'src/render/headless-renderer.js'), 'utf8');
    const pipelineSrc = await fs.readFile(path.join(REPO_ROOT, 'src/studio/w12/sidecars/sidecar-pipeline.js'), 'utf8');
    assert.ok(rendererSrc.includes('designSystemSidecarSha256'));
    assert.ok(rendererSrc.includes('/src/studio/w12/sidecars/sidecar-pipeline.js'));
    assert.ok(pipelineSrc.includes('applyDesignSystemSidecar'));
    assert.ok(pipelineSrc.includes('./design-tokens-eval.js'));
  });

  it('enforces recursive UI static hygiene on all new W12-M5 UI modules', async () => {
    const files = [
      'src/studio/ui/w12/asset-browser-v2.js',
      'src/studio/ui/w12/component-library-panel.js',
      'src/studio/ui/w12/design-system-panel.js',
      'src/studio/w12/sidecars/design-tokens-eval.js',
    ];
    for (const rel of files) {
      const content = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
      assert.equal(/from\s+['"]node:/.test(content), false, `${rel} must not import node:*`);
      assert.equal(/\bMath\.random\s*\(/.test(content), false, `${rel} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(content), false, `${rel} must not use Date.now()`);
      assert.equal(/\.innerHTML\s*=/.test(content), false, `${rel} must not assign innerHTML`);
      assert.equal(/data-template-id/.test(content), false, `${rel} must never use data-template-id`);
      assert.equal(/setAttribute\(['"]style['"]/.test(content), false, `${rel} must not use inline style attribute strings`);
      assert.equal(/https?:\/\//.test(content), false, `${rel} must not reference external URLs`);
    }
  });

  it('allows uncanonicalized aliasRoot -> realWs and rejects evil-link & dot-link (.fremion) across all 3 M5 stores', async () => {
    const outer = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m5-alias-'));
    try {
      const realWs = path.join(outer, 'real-ws');
      const projectsRoot = path.join(realWs, 'projects');
      const realSceneDir = path.join(realWs, 'scene-real', 'nested');
      const dotDir = path.join(realWs, '.fremion', 'nested');
      const outsideDir = path.join(outer, 'outside', 'nested');
      await fs.mkdir(projectsRoot, { recursive: true });
      await fs.mkdir(realSceneDir, { recursive: true });
      await fs.mkdir(dotDir, { recursive: true });
      await fs.mkdir(outsideDir, { recursive: true });
      await fs.writeFile(path.join(realSceneDir, 'scene.js'), 'export default {};\n', 'utf8');
      await fs.writeFile(path.join(dotDir, 'scene.js'), 'export default {};\n', 'utf8');
      await fs.writeFile(path.join(outsideDir, 'scene.js'), 'export default {};\n', 'utf8');

      const aliasRoot = path.join(outer, 'alias-ws');
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      await fs.symlink(realWs, aliasRoot, linkType);

      let evilCreated = false;
      let dotLinkCreated = false;
      try {
        await fs.symlink(path.join(outer, 'outside'), path.join(realWs, 'evil-link'), linkType);
        evilCreated = true;
      } catch { /* OS may forbid */ }
      try {
        await fs.symlink(path.join(realWs, '.fremion'), path.join(realWs, 'dot-link'), linkType);
        dotLinkCreated = true;
      } catch { /* OS may forbid */ }

      const assetStore = new AssetIndexStore({ workspaceRoot: realWs, projectsRoot, assetsRoot: path.join(REPO_ROOT, 'assets') });
      const dsStore = new DesignSystemStore({ workspaceRoot: realWs, projectsRoot });
      const cmpStore = new ComponentStore({ workspaceRoot: realWs, projectsRoot, assetsRoot: path.join(REPO_ROOT, 'assets') });

      // Valid scene reached through uncanonicalized aliasRoot MUST PASS across all 3 stores
      const validAliasScene = path.join(aliasRoot, 'scene-real', 'nested', 'scene.js');
      assert.equal(assetStore._resolveScopeDir({ scenePath: validAliasScene }).projectId, null);
      assert.ok(dsStore._resolveFile({ scenePath: validAliasScene }).endsWith('scene.design-system.json'));
      assert.ok(cmpStore._resolveProjectFile({ scenePath: validAliasScene }).filePath.endsWith('components.json'));

      // Extended device prefixes rejected 403
      assert.throws(() => assetStore._resolveScopeDir({ scenePath: `\\\\?\\${validAliasScene}` }), (err) => err.statusCode === 403);
      assert.throws(() => dsStore._resolveFile({ scenePath: `\\\\.\\${validAliasScene}` }), (err) => err.statusCode === 403);
      assert.throws(() => cmpStore._resolveProjectFile({ scenePath: `\\\\?\\${validAliasScene}` }), (err) => err.statusCode === 403);

      // Symlink escaping root rejected 403 across all 3 stores
      if (evilCreated) {
        const evilAliasScene = path.join(aliasRoot, 'evil-link', 'nested', 'scene.js');
        assert.throws(() => assetStore._resolveScopeDir({ scenePath: evilAliasScene }), (err) => err.statusCode === 403);
        assert.throws(() => dsStore._resolveFile({ scenePath: evilAliasScene }), (err) => err.statusCode === 403);
        assert.throws(() => cmpStore._resolveProjectFile({ scenePath: evilAliasScene }), (err) => err.statusCode === 403);
      }

      // Symlink targeting `.fremion` rejected 403 across all 3 stores
      if (dotLinkCreated) {
        const dotAliasScene = path.join(aliasRoot, 'dot-link', 'nested', 'scene.js');
        assert.throws(() => assetStore._resolveScopeDir({ scenePath: dotAliasScene }), (err) => err.statusCode === 403);
        assert.throws(() => dsStore._resolveFile({ scenePath: dotAliasScene }), (err) => err.statusCode === 403);
        assert.throws(() => cmpStore._resolveProjectFile({ scenePath: dotAliasScene }), (err) => err.statusCode === 403);
      }
    } finally {
      await fs.rm(outer, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
    }
  });
});
