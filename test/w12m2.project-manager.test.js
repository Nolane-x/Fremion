import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  ProjectStore,
  PROJECT_SCHEMA,
  parseSafeJson,
  normalizeSlug,
  assertValidRelPath,
  validateProjectManifest,
  buildUstarArchiveBuffer,
  validateUstarArchive,
} from '../src/studio/w12/project-store.js';
import { createProjectRoutes } from '../src/studio/w12/project-routes.js';
import { PROJECT_TEMPLATES } from '../src/studio/collab-helpers.js';
import {
  MCP_SERVER_INFO,
  MCP_RESOURCES,
  MCP_TOOLS,
  createMcpDispatcher,
} from '../bin/fremion-mcp.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

async function withTempWorkspace(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m2-'));
  try {
    await fs.mkdir(path.join(root, 'projects'), { recursive: true });
    await fs.mkdir(path.join(root, 'scenes'), { recursive: true });
    await fs.mkdir(path.join(root, 'assets'), { recursive: true });
    await fs.mkdir(path.join(root, 'dist', 'packages'), { recursive: true });
    return await fn(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeRawTarEntry(name, typeflag, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(header, 0);
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${payload.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  const rem = payload.length % 512;
  const pad = rem === 0 ? Buffer.alloc(0) : Buffer.alloc(512 - rem, 0);
  const tar = Buffer.concat([header, payload, pad, Buffer.alloc(1024, 0)]);
  return zlib.gzipSync(tar);
}

async function listFilesRecursive(dirPath) {
  const out = [];
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...await listFilesRecursive(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

describe('W12-M2: ProjectStore CRUD, Templates & Legacy Import', () => {
  it('creates projects across all 5 templates, lists legacy scenes, imports non-destructively, clones, renames, archives, and safely deletes', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });

      // Seed a legacy scene
      const legacyDir = path.join(root, 'scenes', 'demo-legacy');
      await fs.mkdir(legacyDir, { recursive: true });
      const legacySrc = "import { PALETTE } from '../../src/index.js';\nexport default { id: 'demo-legacy', fps: 60 };\n";
      await fs.writeFile(path.join(legacyDir, 'scene.js'), legacySrc, 'utf8');
      await fs.writeFile(path.join(legacyDir, 'scene.layout.json'), JSON.stringify({ version: 1, nodes: {}, waypoints: {} }), 'utf8');

      // Create all 5 templates
      for (const tpl of PROJECT_TEMPLATES) {
        const created = await store.createProject({
          slug: `tpl-${tpl.replace(/_/g, '-')}`,
          title: `Dự án ${tpl}`.normalize('NFD'),
          template: tpl,
          aspect: tpl === 'blank' ? '9:16' : '16:9',
          fps: tpl === 'blank' ? 30 : 60,
          tags: ['wave12', tpl],
          author: tpl === 'manim_proof' ? 'agent' : 'human',
        });
        assert.equal(created.schema, PROJECT_SCHEMA);
        assert.equal(created.template, tpl);
        assert.equal(created.title, `Dự án ${tpl}`.normalize('NFC'));
        assert.equal(created.healthy, true);
        assert.equal(created.lastAuthor, tpl === 'manim_proof' ? 'agent' : 'human');
        const sceneStat = await fs.stat(path.join(root, 'projects', created.projectId, 'scene.js'));
        assert.ok(sceneStat.size > 100);
      }

      const list = await store.listProjects();
      assert.equal(list.projects.length, 5);
      assert.equal(list.legacyScenes.length, 1);
      assert.equal(list.legacyScenes[0].source, 'scene');
      assert.equal(list.legacyScenes[0].readOnly, true);
      assert.equal(list.templates.length, 5);

      // Non-destructive import
      const imported = await store.importSceneToProject({
        scenePath: 'scenes/demo-legacy/scene.js',
        slug: 'imported-demo',
        title: 'Cảnh nhập'.normalize('NFD'),
      });
      assert.equal(imported.projectId, 'imported-demo');
      assert.equal(imported.template, 'imported');
      assert.equal(await fs.readFile(path.join(legacyDir, 'scene.js'), 'utf8'), legacySrc);
      const copiedLayout = await fs.stat(path.join(root, 'projects', 'imported-demo', 'scene.layout.json'));
      assert.ok(copiedLayout.isFile());

      // Update / Pin / Archive / Clone / Rename
      const pinned = await store.updateProject('imported-demo', { pinned: true, description: 'Ghi chú'.normalize('NFD') });
      assert.equal(pinned.pinned, true);
      assert.equal(pinned.seq, 2);
      assert.equal(pinned.description, 'Ghi chú'.normalize('NFC'));

      const cloned = await store.cloneProject('imported-demo', { slug: 'imported-clone', title: 'Bản sao' });
      assert.equal(cloned.projectId, 'imported-clone');
      assert.equal(cloned.pinned, false);

      const renamed = await store.renameProject('imported-clone', { slug: 'imported-renamed', title: 'Đã đổi tên' });
      assert.equal(renamed.projectId, 'imported-renamed');
      assert.equal(renamed.title, 'Đã đổi tên');

      const archived = await store.archiveProject('imported-renamed', { archived: true });
      assert.equal(archived.archived, true);
      const activeOnly = await store.listProjects({ includeArchived: false, includeLegacyScenes: false });
      assert.equal(activeOnly.projects.some((p) => p.projectId === 'imported-renamed'), false);

      // Safe delete requires explicit confirm or matching slug
      await assert.rejects(() => store.deleteProject('imported-renamed', {}), /confirm/i);
      await assert.rejects(() => store.deleteProject('imported-renamed', { confirmSlug: 'wrong' }), /confirm/i);
      const del = await store.deleteProject('imported-renamed', { confirmSlug: 'imported-renamed' });
      assert.equal(del.ok, true);
    });
  });

  it('rejects traversal, absolute paths, drive letters, reserved names, prototype pollution, symlinks, and hardlinks', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });

      assert.equal(normalizeSlug('Giải Tích — Đạo Hàm 01'), 'giai-tich-dao-ham-01');
      assert.throws(() => assertValidRelPath('../escape.js'), /traversal/i);
      assert.throws(() => assertValidRelPath('/etc/passwd'), /absolute/i);
      assert.throws(() => assertValidRelPath('C:\\Windows\\win.ini'), /absolute|drive|stream/i);
      assert.throws(() => assertValidRelPath('C:relative.txt'), /drive|stream/i);
      assert.throws(() => assertValidRelPath('a:stream.txt'), /drive|stream/i);
      assert.throws(() => assertValidRelPath('CON'), /reserved/i);
      assert.throws(() => assertValidRelPath('foo%2e%2e/bar'), /encoded traversal/i);
      assert.throws(() => assertValidRelPath('foo\0bar'), /NUL/i);

      assert.throws(() => parseSafeJson('{"__proto__":{"polluted":true}}'), /prototype/i);
      assert.throws(() => parseSafeJson('{"nested":{"constructor":{"x":1}}}'), /prototype/i);
      assert.throws(() => parseSafeJson('{"prototype":{}}'), /prototype/i);
      assert.throws(() => validateProjectManifest({
        schema: PROJECT_SCHEMA,
        seq: 1,
        projectId: 'valid-id',
        title: 'Valid',
        scenes: ['scene.js'],
        evilExtra: 123,
      }), /Unknown top-level key/i);

      // Hardlink rejection inside project
      const proj = await store.createProject({ slug: 'sec-test', title: 'Security Test' });
      const origPath = path.join(root, 'projects', proj.projectId, 'extra.json');
      const linkPath = path.join(root, 'projects', proj.projectId, 'extra-hardlink.json');
      await fs.writeFile(origPath, '{"ok":true}', 'utf8');
      await fs.link(origPath, linkPath);
      const report = await store.auditIntegrity(proj.projectId);
      assert.equal(report.ok, true);
      assert.ok(report.skippedLinks.some((s) => s.relPath === 'extra-hardlink.json' && s.reason === 'hardlink'), 'auditIntegrity must surface skipped hardlink');
      assert.ok(report.issues.some((i) => i.kind === 'skipped-link' && i.path === 'extra-hardlink.json' && i.severity === 'warning'));
      // Hardlinked files are excluded from safe project scan (never read/packaged)
      const pkg = await store.packageProject(proj.projectId, { dryRun: true });
      assert.equal(pkg.files.some((f) => f.path === 'extra-hardlink.json'), false);

      // Explicit slug traversal / separator / drive / NUL rejections across create, clone, rename, import
      for (const badSlug of ['../escape', 'foo/bar', 'foo\\bar', 'C:\\evil', 'CON', 'a\0b']) {
        await assert.rejects(() => store.createProject({ slug: badSlug, title: 'Bad' }), /Invalid slug/i);
        await assert.rejects(() => store.cloneProject(proj.projectId, { slug: badSlug }), /Invalid slug/i);
        await assert.rejects(() => store.renameProject(proj.projectId, { slug: badSlug }), /Invalid slug/i);
      }
      const legDir = path.join(root, 'scenes', 'leg-sec');
      await fs.mkdir(legDir, { recursive: true });
      await fs.writeFile(path.join(legDir, 'scene.js'), 'export default { id: "leg-sec", fps: 60 };\n', 'utf8');
      await assert.rejects(
        () => store.importSceneToProject({ scenePath: 'scenes/leg-sec/scene.js', slug: '../evil-import' }),
        /Invalid slug/i,
      );

      // Non-object settings rejection in updateProject & commitAutosave
      for (const badSettings of [null, 'bad', [1, 2], 42]) {
        await assert.rejects(() => store.updateProject(proj.projectId, { settings: badSettings }), /settings must be a plain object/i);
        await assert.rejects(() => store.commitAutosave(proj.projectId, { patch: { settings: badSettings } }), /settings must be a plain object/i);
      }

      // createProject honors aspect/fps in generated scene.js
      const vert = await store.createProject({ slug: 'vert-30', title: 'Vertical 30', aspect: '9:16', fps: 30 });
      const vertSrc = await fs.readFile(path.join(root, 'projects', vert.projectId, 'scene.js'), 'utf8');
      assert.match(vertSrc, /width:\s*1080/);
      assert.match(vertSrc, /height:\s*1920/);
      assert.match(vertSrc, /fps:\s*30/);

      // packageProject rejects symlink/junction escape at outPath
      const outsidePkgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-pkg-esc-'));
      let pkgSymOk = false;
      try {
        await fs.symlink(outsidePkgDir, path.join(root, 'dist', 'packages', 'linkdir'), process.platform === 'win32' ? 'junction' : 'dir');
        pkgSymOk = true;
      } catch {
        pkgSymOk = false;
      }
      try {
        if (pkgSymOk) {
          await assert.rejects(
            () => store.packageProject(proj.projectId, { outPath: 'linkdir/escaped.tar.gz' }),
            /Symbolic link|escapes/i,
          );
          await assert.rejects(() => fs.stat(path.join(outsidePkgDir, 'escaped.tar.gz')));
        }
      } finally {
        await fs.rm(outsidePkgDir, { recursive: true, force: true });
      }

      // Reject relinking to a hardlink
      await assert.rejects(
        () => store.relinkAsset(proj.projectId, { brokenRef: './missing.json', newTarget: 'extra-hardlink.json' }),
        /Hardlink/i,
      );

      // Symlink rejection (when OS permits symlink creation)
      const symlinkPath = path.join(root, 'projects', proj.projectId, 'sym.json');
      let createdSymlink = false;
      try {
        await fs.symlink(origPath, symlinkPath, 'file');
        createdSymlink = true;
      } catch {
        createdSymlink = false;
      }
      if (createdSymlink) {
        await assert.rejects(
          () => store.relinkAsset(proj.projectId, { brokenRef: './missing.json', newTarget: 'sym.json' }),
          /Symbolic link/i,
        );
      }

      // markDirty / recoverFromJournal containment, extension allowlist, size cap & manifest validation
      await assert.rejects(
        () => store.markDirty(proj.projectId, { target: '.fremion/journal.json' }),
        /\.fremion/i,
      );
      await assert.rejects(
        () => store.markDirty(proj.projectId, { target: '.FREMION/journal.json' }),
        /\.fremion/i,
      );
      await assert.rejects(
        () => store.markDirty(proj.projectId, { snapshot: { files: { '.fremion/evil.json': '{}' } } }),
        /\.fremion/i,
      );
      await assert.rejects(
        () => store.markDirty(proj.projectId, { snapshot: { files: { '.Fremion/evil.json': '{}' } } }),
        /\.fremion/i,
      );
      await assert.rejects(
        () => store.markDirty(proj.projectId, { snapshot: { files: { 'bad.exe': 'MZ' } } }),
        /disallowed extension/i,
      );
      await assert.rejects(
        () => store.markDirty(proj.projectId, { snapshot: { files: { 'big.json': 'x'.repeat(8 * 1024 * 1024 + 64) } } }),
        /exceeds maximum size/i,
      );
      await assert.rejects(
        () => store.markDirty(proj.projectId, { snapshot: { files: { 'fremion.project.json': '{"bad":' } } }),
        /Invalid JSON/i,
      );
      await assert.rejects(
        () => store.markDirty(proj.projectId, { snapshot: { files: { 'FREMION.PROJECT.JSON': '{"bad":' } } }),
        /Invalid JSON/i,
      );
      // Inject corrupt snapshot directly into journal.json and verify recoverFromJournal rejects WITHOUT mutating disk
      const manifestPath = path.join(root, 'projects', proj.projectId, 'fremion.project.json');
      const manifestBefore = await fs.readFile(manifestPath, 'utf8');
      const journalPath = path.join(root, 'projects', proj.projectId, '.fremion', 'journal.json');
      await fs.writeFile(journalPath, JSON.stringify({
        schema: 'fremion.project-journal/v1',
        projectId: proj.projectId,
        seq: 5,
        dirty: true,
        lastSavedSeq: 1,
        pendingSnapshot: { files: { 'fremion.project.json': '{"schema":"wrong"}' } },
        entries: [],
      }), 'utf8');
      await assert.rejects(() => store.recoverFromJournal(proj.projectId), /Invalid project schema/i);
      assert.equal(await fs.readFile(manifestPath, 'utf8'), manifestBefore, 'recoverFromJournal must not mutate manifest on invalid snapshot');

      // Agent cannot flip archived via markDirty + recoverFromJournal, and mismatched projectId is rejected
      const curManifestObj = JSON.parse(manifestBefore);
      await store.markDirty(proj.projectId, {
        snapshot: { files: { 'fremion.project.json': JSON.stringify({ ...curManifestObj, archived: true }) } },
        author: 'agent',
      });
      await assert.rejects(
        () => store.recoverFromJournal(proj.projectId, { author: 'agent' }),
        (err) => err.statusCode === 403,
      );
      assert.equal(JSON.parse(await fs.readFile(manifestPath, 'utf8')).archived, false);
      await store.markDirty(proj.projectId, {
        snapshot: { files: { 'fremion.project.json': JSON.stringify({ ...curManifestObj, projectId: 'other-slug' }) } },
      });
      await assert.rejects(
        () => store.recoverFromJournal(proj.projectId),
        /does not match/i,
      );

      // listProjects() resilience: corrupt journal degrades cleanly; recoverFromJournal refuses to wipe corrupt journal
      await fs.writeFile(journalPath, '{broken-journal', 'utf8');
      const recCorrupt = await store.getRecoveryState(proj.projectId);
      assert.equal(recCorrupt.corrupted, true);
      assert.equal(recCorrupt.pendingCount, 0);
      await assert.rejects(() => store.recoverFromJournal(proj.projectId), /Corrupted journal/i);
      assert.equal(await fs.readFile(journalPath, 'utf8'), '{broken-journal');
      const listedCorruptJournal = await store.listProjects({ includeLegacyScenes: false });
      const cjRow = listedCorruptJournal.projects.find((p) => p.projectId === proj.projectId);
      assert.ok(cjRow, 'Project with corrupt journal must stay listed');
      assert.equal(cjRow.dirty, true);
      assert.equal(cjRow.journalCorrupted, true);
      assert.equal(cjRow.pendingCount, 0);

      const badProjDir = path.join(root, 'projects', 'corrupt-proj');
      await fs.mkdir(badProjDir, { recursive: true });
      await fs.writeFile(path.join(badProjDir, 'fremion.project.json'), '{not-json', 'utf8');
      const listedCorruptManifest = await store.listProjects({ includeLegacyScenes: false });
      assert.ok(listedCorruptManifest.errors.some((e) => e.projectId === 'corrupt-proj'), 'errors[] must include corrupt manifest project');
      const cmRow = listedCorruptManifest.projects.find((p) => p.projectId === 'corrupt-proj');
      assert.ok(cmRow && cmRow.corrupted === true && cmRow.healthy === false);
      await fs.rm(badProjDir, { recursive: true, force: true });

      // aspect-only settings update applies aspectToDims in updateProject & commitAutosave
      const aspProj = await store.createProject({ slug: 'aspect-proj', title: 'Aspect Test', aspect: '16:9', fps: 60 });
      assert.equal(aspProj.settings.width, 1920);
      assert.equal(aspProj.settings.height, 1080);
      const updVert = await store.updateProject('aspect-proj', { settings: { aspect: '9:16' } });
      assert.equal(updVert.settings.width, 1080);
      assert.equal(updVert.settings.height, 1920);
      await store.commitAutosave('aspect-proj', { patch: { settings: { aspect: '1:1' } } });
      const afterAuto = await store.getProject('aspect-proj');
      assert.equal(afterAuto.settings.width, 1080);
      assert.equal(afterAuto.settings.height, 1080);
    });
  });
});

describe('W12-M2: Journal Recovery, Checkpoints, Diff, Integrity & Deterministic USTAR Packager', () => {
  it('supports dirty autosave journal recovery and dismiss', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });
      await store.createProject({ slug: 'journal-proj', title: 'Original Title' });

      // Mark dirty after several manifest updates -> pendingCount must use journal seqs, NOT journalSeq - manifest.seq
      await store.updateProject('journal-proj', { title: 'Bump 1' });
      await store.updateProject('journal-proj', { title: 'Bump 2' });
      await store.updateProject('journal-proj', { title: 'Bump 3' });
      const dirty = await store.markDirty('journal-proj', {
        target: 'fremion.project.json',
        summary: 'Edited title before crash',
        snapshot: { manifestPatch: { title: 'Recovered Title' } },
      });
      assert.equal(dirty.dirty, true);

      const stateBefore = await store.getRecoveryState('journal-proj');
      assert.equal(stateBefore.dirty, true);
      assert.equal(stateBefore.pendingCount, 1);
      const listed = await store.listProjects({ includeLegacyScenes: false });
      const summary = listed.projects.find((p) => p.projectId === 'journal-proj');
      assert.equal(summary.pendingCount, 1);
      assert.equal(summary.journalLastSavedSeq, 1);

      const recovered = await store.recoverFromJournal('journal-proj');
      assert.equal(recovered.recovered, true);
      const after = await store.getProject('journal-proj');
      assert.equal(after.title, 'Recovered Title');
      assert.equal(after.dirty, false);

      // Mark dirty then dismiss
      await store.markDirty('journal-proj', { snapshot: { manifestPatch: { title: 'Discard Me' } } });
      const dismissed = await store.dismissRecovery('journal-proj');
      assert.equal(dismissed.dismissed, true);
      assert.equal((await store.getProject('journal-proj')).title, 'Recovered Title');
    });
  });

  it('creates named checkpoints, computes structured diff, and auto-creates a pre-restore safety checkpoint on restore', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });
      await store.createProject({ slug: 'cp-proj', title: 'Version One' });

      const cp1 = await store.createCheckpoint('cp-proj', { name: 'Hook Locked', note: 'Initial draft' });
      assert.equal(cp1.seq, 1);

      await store.updateProject('cp-proj', { title: 'Version Two', tags: ['v2'] });
      await fs.writeFile(path.join(root, 'projects', 'cp-proj', 'notes.json'), '{"v":2}', 'utf8');

      const cp2 = await store.createCheckpoint('cp-proj', { name: 'Title Bump' });
      assert.equal(cp2.seq, 2);

      // Diff cp1 vs cp2
      const diff12 = await store.diffCheckpoints('cp-proj', { fromId: cp1.id, toId: cp2.id });
      assert.equal(diff12.hasChanges, true);
      assert.ok(diff12.added.some((a) => a.path === 'notes.json'));
      assert.ok(diff12.fieldDiffs.some((f) => f.field === 'title' && f.before === 'Version One' && f.after === 'Version Two'));

      // Restore cp1 -> MUST auto-create a pre-restore safety checkpoint!
      const restored = await store.restoreCheckpoint('cp-proj', { checkpointId: cp1.id });
      assert.equal(restored.ok, true);
      assert.equal(restored.safetyCheckpoint.isAutoPreRestore, true);
      assert.equal(restored.project.title, 'Version One');

      // notes.json removed on restore to cp1
      await assert.rejects(() => fs.stat(path.join(root, 'projects', 'cp-proj', 'notes.json')));

      // Safety checkpoint preserved in list
      const allCps = await store.listCheckpoints('cp-proj');
      assert.equal(allCps.checkpoints.length, 3);
      assert.equal(allCps.checkpoints.some((c) => c.isAutoPreRestore), true);

      // Diff cp1 vs working tree (only bumped seq/updatedSeq/updatedAt)
      const diffWork = await store.diffCheckpoints('cp-proj', { fromId: cp1.id, toId: 'working' });
      assert.equal(diffWork.added.length, 0);
      assert.equal(diffWork.removed.length, 0);

      // Tampered checkpoint with traversal path must throw BEFORE deleting any working file or creating backup
      await fs.writeFile(path.join(root, 'projects', 'cp-proj', 'keep-me.json'), '{"keep":true}', 'utf8');
      const cpPath = path.join(root, 'projects', 'cp-proj', '.fremion', 'checkpoints', `${cp1.id}.json`);
      const cpDoc = JSON.parse(await fs.readFile(cpPath, 'utf8'));
      cpDoc.files['../escape.js'] = { sha256: 'abc', bytes: 1, content: 'x' };
      await fs.writeFile(cpPath, JSON.stringify(cpDoc), 'utf8');
      const cpCountBefore = (await store.listCheckpoints('cp-proj')).checkpoints.length;
      await assert.rejects(() => store.restoreCheckpoint('cp-proj', { checkpointId: cp1.id }), /traversal/i);
      const keepStat = await fs.stat(path.join(root, 'projects', 'cp-proj', 'keep-me.json'));
      assert.equal(keepStat.isFile(), true);
      assert.equal((await store.listCheckpoints('cp-proj')).checkpoints.length, cpCountBefore);

      // Tampered checkpoint with .fremion/ entry (incl. mixed-case .FREMION/) must reject with 403 before creating backup
      delete cpDoc.files['../escape.js'];
      cpDoc.files['.fremion/journal.json'] = { sha256: 'abc', bytes: 2, content: '{}' };
      await fs.writeFile(cpPath, JSON.stringify(cpDoc), 'utf8');
      await assert.rejects(() => store.restoreCheckpoint('cp-proj', { checkpointId: cp1.id }), (err) => err.statusCode === 403);
      assert.equal((await store.listCheckpoints('cp-proj')).checkpoints.length, cpCountBefore);
      delete cpDoc.files['.fremion/journal.json'];
      cpDoc.files['.FREMION/journal.json'] = { sha256: 'abc', bytes: 2, content: '{}' };
      await fs.writeFile(cpPath, JSON.stringify(cpDoc), 'utf8');
      await assert.rejects(() => store.restoreCheckpoint('cp-proj', { checkpointId: cp1.id }), (err) => err.statusCode === 403);
      assert.equal((await store.listCheckpoints('cp-proj')).checkpoints.length, cpCountBefore);

      // Tampered checkpoint with bad per-file sha256 must reject with 400 before creating backup
      delete cpDoc.files['.FREMION/journal.json'];
      cpDoc.files['scene.js'].content += '\n// tampered\n';
      await fs.writeFile(cpPath, JSON.stringify(cpDoc), 'utf8');
      await assert.rejects(() => store.restoreCheckpoint('cp-proj', { checkpointId: cp1.id }), /SHA-256 mismatch/i);
      assert.equal((await store.listCheckpoints('cp-proj')).checkpoints.length, cpCountBefore);

      // Tampered aggregate digest must reject with 400 before creating backup
      const cp2Path = path.join(root, 'projects', 'cp-proj', '.fremion', 'checkpoints', `${cp2.id}.json`);
      const cp2Doc = JSON.parse(await fs.readFile(cp2Path, 'utf8'));
      cp2Doc.digest = '0'.repeat(64);
      await fs.writeFile(cp2Path, JSON.stringify(cp2Doc), 'utf8');
      await assert.rejects(() => store.restoreCheckpoint('cp-proj', { checkpointId: cp2.id }), /digest mismatch/i);
      assert.equal((await store.listCheckpoints('cp-proj')).checkpoints.length, cpCountBefore);

      // Concurrent clone + update + package must serialize cleanly without deadlock
      const [cloneRes, pkgRes, updRes] = await Promise.all([
        store.cloneProject('cp-proj', { slug: 'cp-proj-concurrent' }),
        store.packageProject('cp-proj', { dryRun: true }),
        store.updateProject('cp-proj', { description: 'Concurrent update' }),
      ]);
      assert.equal(cloneRes.projectId, 'cp-proj-concurrent');
      assert.equal(pkgRes.ok, true);
      assert.equal(updRes.description, 'Concurrent update');
    });
  });

  it('audits project integrity, detects missing assets & invalid JSON, and safely relinks references', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });
      await store.createProject({ slug: 'int-proj', title: 'Integrity Demo' });
      const projDir = path.join(root, 'projects', 'int-proj');

      // Add a valid asset and a scene referencing a broken path
      await fs.writeFile(path.join(projDir, 'good-plate.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'binary');
      await fs.writeFile(
        path.join(projDir, 'bad-sidecar.json'),
        '{"broken":',
        'utf8',
      );
      await fs.writeFile(
        path.join(projDir, 'scene.js'),
        "export const cfg = { src: './missing-plate.png' };\n",
        'utf8',
      );

      // Project summary healthy flag must match auditIntegrity().healthy
      const listedBefore = await store.listProjects({ includeLegacyScenes: false });
      assert.equal(listedBefore.projects.find((p) => p.projectId === 'int-proj').healthy, false);

      const before = await store.auditIntegrity('int-proj');
      assert.equal(before.healthy, false);
      assert.equal(before.invalidJson.length, 1);
      assert.equal(before.missingAssets.length, 1);
      assert.equal(before.missingAssets[0].ref, './missing-plate.png');

      // Relink to existing safe file (must NOT corrupt substring matches like data.png or sub/a.png)
      const relink = await store.relinkAsset('int-proj', {
        brokenRef: './missing-plate.png',
        newTarget: 'good-plate.png',
      });
      assert.equal(relink.replacedCount, 1);
      assert.equal(relink.integrity.missingAssets.length, 0);

      await fs.writeFile(
        path.join(projDir, 'scene.js'),
        "export const cfg = { a: 'a.png', b: 'data.png', c: 'sub/a.png' };\n",
        'utf8',
      );
      await store.relinkAsset('int-proj', { brokenRef: 'a.png', newTarget: 'good-plate.png' });
      const relinkedSrc = await fs.readFile(path.join(projDir, 'scene.js'), 'utf8');
      assert.equal(relinkedSrc, "export const cfg = { a: './good-plate.png', b: 'data.png', c: 'sub/a.png' };\n");
      await fs.writeFile(
        path.join(projDir, 'scene.js'),
        "export const cfg = { src: './good-plate.png' };\n",
        'utf8',
      );

      // relinkAsset rejects protected manifest & .fremion/** (incl. mixed case) as sourceFile and excludes them from scan
      await assert.rejects(
        () => store.relinkAsset('int-proj', { brokenRef: 'scene.js', newTarget: 'good-plate.png', sourceFile: 'fremion.project.json' }),
        (err) => err.statusCode === 403,
      );
      await assert.rejects(
        () => store.relinkAsset('int-proj', { brokenRef: 'scene.js', newTarget: 'good-plate.png', sourceFile: 'FREMION.PROJECT.JSON' }),
        (err) => err.statusCode === 403,
      );
      await assert.rejects(
        () => store.relinkAsset('int-proj', { brokenRef: 'scene.js', newTarget: 'good-plate.png', sourceFile: '.fremion/journal.json' }),
        (err) => err.statusCode === 403,
      );
      await assert.rejects(
        () => store.relinkAsset('int-proj', { brokenRef: 'scene.js', newTarget: 'good-plate.png', sourceFile: '.FREMION/journal.json' }),
        (err) => err.statusCode === 403,
      );

      // relinkAsset all-or-nothing: invalid JSON in second file prevents modifying first valid JSON file
      await fs.writeFile(path.join(projDir, 'a-valid.json'), '{"src":"allornothing.png"}', 'utf8');
      await fs.writeFile(path.join(projDir, 'z-broken.json'), '{"src":"allornothing.png", broken}', 'utf8');
      await assert.rejects(
        () => store.relinkAsset('int-proj', { brokenRef: 'allornothing.png', newTarget: 'good-plate.png' }),
        /Invalid JSON/i,
      );
      assert.equal(await fs.readFile(path.join(projDir, 'a-valid.json'), 'utf8'), '{"src":"allornothing.png"}');
      await fs.unlink(path.join(projDir, 'a-valid.json'));
      await fs.unlink(path.join(projDir, 'z-broken.json'));

      // relinkAsset subdir-relative path computation + static backtick literal (ignores interpolated backticks)
      await fs.mkdir(path.join(projDir, 'sub'), { recursive: true });
      await fs.writeFile(
        path.join(projDir, 'sub', 'child.js'),
        'export const a = { src: `missing-sub.png`, dyn: `./${x}.png` };\n',
        'utf8',
      );
      await store.relinkAsset('int-proj', { brokenRef: 'missing-sub.png', newTarget: 'good-plate.png' });
      const subUpdated = await fs.readFile(path.join(projDir, 'sub', 'child.js'), 'utf8');
      assert.equal(subUpdated, 'export const a = { src: `../good-plate.png`, dyn: `./${x}.png` };\n');
      await fs.rm(path.join(projDir, 'sub'), { recursive: true, force: true });

      // relinkAsset rejects broken JSON if replacement invalidates JSON (never corrupts file)
      await fs.writeFile(path.join(projDir, 'valid-sidecar.json'), '{"src":"old.png"}', 'utf8');
      await store.relinkAsset('int-proj', { brokenRef: 'old.png', newTarget: 'good-plate.png', sourceFile: 'valid-sidecar.json' });
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(projDir, 'valid-sidecar.json'), 'utf8')), { src: './good-plate.png' });
      await fs.unlink(path.join(projDir, 'valid-sidecar.json'));

      // Remove invalid json -> becomes healthy
      await fs.unlink(path.join(projDir, 'bad-sidecar.json'));
      const after = await store.auditIntegrity('int-proj');
      assert.equal(after.healthy, true);
      assert.equal(after.score, 100);
      const listedAfter = await store.listProjects({ includeLegacyScenes: false });
      assert.equal(listedAfter.projects.find((p) => p.projectId === 'int-proj').healthy, true);
    });
  });

  it('builds byte-for-byte deterministic POSIX USTAR .tar.gz archives and rejects forbidden typeflags 1,2,3,4,6', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });
      await store.createProject({ slug: 'pkg-proj', title: 'Package Demo' });
      const projDir = path.join(root, 'projects', 'pkg-proj');

      // Add excluded dirs & temp files
      await fs.mkdir(path.join(projDir, 'node_modules', 'junk'), { recursive: true });
      await fs.writeFile(path.join(projDir, 'node_modules', 'junk', 'a.js'), 'x', 'utf8');
      await fs.mkdir(path.join(projDir, 'dist'), { recursive: true });
      await fs.writeFile(path.join(projDir, 'dist', 'out.mp4'), 'x', 'utf8');
      await fs.writeFile(path.join(projDir, 'draft.tmp-123'), 'temp', 'utf8');

      const pkg1 = await store.packageProject('pkg-proj');
      const pkg2 = await store.packageProject('pkg-proj');
      assert.equal(pkg1.sha256, pkg2.sha256, 'Repeated packaging must be byte-for-byte deterministic');
      assert.equal(pkg1.deterministic, true);
      assert.equal(pkg1.files.some((f) => f.path.includes('node_modules')), false);
      assert.equal(pkg1.files.some((f) => f.path.includes('dist/')), false);
      assert.equal(pkg1.files.some((f) => f.path.includes('.tmp-')), false);

      // Inspect raw tar headers: verify mtime=0, uid=0, gid=0, USTAR magic
      const gzBuf = await fs.readFile(pkg1.archivePath);
      const tarBuf = zlib.gunzipSync(gzBuf);
      assert.equal(tarBuf.subarray(257, 263).toString('ascii'), 'ustar\0');
      assert.equal(tarBuf.subarray(136, 147).toString('ascii'), '00000000000'); // mtime = 0
      assert.equal(tarBuf.subarray(108, 115).toString('ascii'), '0000000'); // uid = 0
      assert.equal(tarBuf.subarray(116, 123).toString('ascii'), '0000000'); // gid = 0
      assert.equal(gzBuf[4] | gzBuf[5] | gzBuf[6] | gzBuf[7], 0); // gzip mtime = 0

      const validated = validateUstarArchive(gzBuf);
      assert.equal(validated.ok, true);
      assert.ok(validated.entryCount >= 2);

      // Reject forbidden POSIX typeflags '1' (hardlink), '2' (symlink), '3' (char), '4' (block), '6' (FIFO)
      for (const flag of ['1', '2', '3', '4', '6']) {
        const badTgz = makeRawTarEntry('evil/entry', flag);
        assert.throws(
          () => validateUstarArchive(badTgz),
          new RegExp(`typeflag "${flag}"`),
          `Must reject USTAR typeflag '${flag}'`,
        );
      }

      // Reject traversal path inside archive
      const traversalTgz = makeRawTarEntry('../escape.txt', '0', Buffer.from('boom'));
      assert.throws(() => validateUstarArchive(traversalTgz), /traversal/i);

      // Reject duplicate entry paths inside archive
      const dupBuf = buildUstarArchiveBuffer([
        { path: 'demo/dup.txt', type: 'file', data: 'first' },
        { path: 'demo/dup.txt', type: 'file', data: 'second' },
      ]);
      assert.throws(() => validateUstarArchive(dupBuf), /Duplicate archive entry/i);

      // Valid round-trip dir + file buffer builder
      const okBuf = buildUstarArchiveBuffer([
        { path: 'demo', type: 'dir' },
        { path: 'demo/a.txt', type: 'file', data: 'hello' },
      ]);
      assert.equal(validateUstarArchive(okBuf).entryCount, 2);

      // Right-to-left USTAR split: prefix > 155 at rightmost '/', valid at earlier '/'
      const longDeepPath = `${'a'.repeat(50)}/${'b'.repeat(50)}/${'c'.repeat(50)}/${'d'.repeat(12)}/file.txt`;
      const longBuf = buildUstarArchiveBuffer([{ path: longDeepPath, type: 'file', data: 'ok' }]);
      assert.equal(validateUstarArchive(longBuf).entryCount, 1);

      // Long directory path ignoring trailing '/'
      const longDirPath = `${'x'.repeat(50)}/${'y'.repeat(50)}/${'z'.repeat(50)}/sub`;
      const longDirBuf = buildUstarArchiveBuffer([{ path: longDirPath, type: 'dir' }]);
      assert.equal(validateUstarArchive(longDirBuf).entryCount, 1);

      // Reject case-insensitive duplicates
      const caseDupBuf = buildUstarArchiveBuffer([
        { path: 'demo/File.txt', type: 'file', data: '1' },
        { path: 'demo/file.txt', type: 'file', data: '2' },
      ]);
      assert.throws(() => validateUstarArchive(caseDupBuf), /Duplicate archive entry/i);

      // Reject file/directory collisions
      const collBuf = buildUstarArchiveBuffer([
        { path: 'p/foo', type: 'file', data: 'f' },
        { path: 'p/foo/bar.txt', type: 'file', data: 'b' },
      ]);
      assert.throws(() => validateUstarArchive(collBuf), /collision/i);

      // Reject bad magic, bad version, missing 2nd zero EOF block, trailing garbage, trailing slash on file
      const makeCustomTar = ({ magic = 'ustar\0', version = '00', name = 'a.txt', typeflag = '0', eofBytes = 1024, garbage = false } = {}) => {
        const hdr = Buffer.alloc(512, 0);
        Buffer.from(name, 'utf8').copy(hdr, 0);
        hdr.write('0000644\0', 100, 8, 'ascii');
        hdr.write('0000000\0', 108, 8, 'ascii');
        hdr.write('0000000\0', 116, 8, 'ascii');
        hdr.write('00000000000\0', 124, 12, 'ascii');
        hdr.write('00000000000\0', 136, 12, 'ascii');
        hdr.fill(0x20, 148, 156);
        hdr.write(typeflag, 156, 1, 'ascii');
        hdr.write(magic, 257, 6, 'ascii');
        hdr.write(version, 263, 2, 'ascii');
        let sum = 0;
        for (let i = 0; i < 512; i++) sum += hdr[i];
        hdr.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
        hdr[154] = 0;
        hdr[155] = 0x20;
        const tail = Buffer.alloc(eofBytes, 0);
        if (garbage && tail.length > 0) tail[tail.length - 1] = 0x42;
        return zlib.gzipSync(Buffer.concat([hdr, tail]));
      };
      assert.throws(() => validateUstarArchive(makeCustomTar({ magic: 'bad__\0' })), /magic/i);
      assert.throws(() => validateUstarArchive(makeCustomTar({ version: '99' })), /version/i);
      assert.throws(() => validateUstarArchive(makeCustomTar({ eofBytes: 512 })), /EOF/i);
      assert.throws(() => validateUstarArchive(makeCustomTar({ garbage: true })), /garbage/i);
      assert.throws(() => validateUstarArchive(makeCustomTar({ name: 'badfile/', typeflag: '0' })), /end with "\/"/i);
    });
  });

  it('dispatches project routes cleanly including agentToken marking and human-only delete', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });
      const events = [];
      const handler = createProjectRoutes({
        projectStore: store,
        sendJson: (res, status, payload) => { res.status = status; res.payload = payload; },
        readRequestBody: async (req) => req.body || '',
        verifyCollabRead: () => ({ ok: true, actorType: 'human' }),
        verifyCreatorMutation: (req) => ({ ok: true, actorType: req.actor || 'human' }),
        verifyHumanMutation: (req) => (req.actor === 'agent'
          ? { ok: false, status: 403, error: 'human only' }
          : { ok: true, actorType: 'human' }),
        openSceneFile: async (absPath) => ({ scenePath: absPath, id: 'opened', version: 2 }),
        broadcastSse: (name, data) => events.push({ name, data }),
      });

      const call = async (method, urlPath, bodyObj = null, actor = 'human') => {
        const res = {};
        const urlObj = new URL(`http://127.0.0.1:4173${urlPath}`);
        const handled = await handler(
          { method, actor, body: bodyObj ? JSON.stringify(bodyObj) : '' },
          res,
          urlObj.pathname,
          urlObj,
        );
        assert.equal(handled, true);
        return res;
      };

      const createRes = await call('POST', '/api/projects', { title: 'AI Created', slug: 'ai-proj', template: 'manim_proof' }, 'agent');
      assert.equal(createRes.status, 201);
      assert.equal(createRes.payload.project.lastAuthor, 'agent');
      assert.equal(events[0].name, 'project-updated');
      assert.equal(events[0].data.lastAuthor, 'agent');

      const agentDel = await call('POST', '/api/projects/ai-proj/delete', { confirm: true }, 'agent');
      assert.equal(agentDel.status, 403);
      assert.equal((await call('POST', '/api/projects/ai-proj/rename', { slug: 'ai-proj-agent-ren' }, 'agent')).status, 403);
      assert.equal((await call('POST', '/api/projects/ai-proj/archive', { archived: true }, 'agent')).status, 403);
      assert.equal((await call('POST', '/api/projects/ai-proj/recovery/dismiss', {}, 'agent')).status, 403);
      assert.equal((await call('POST', '/api/projects/ai-proj/relink', { brokenRef: 'x.png', newTarget: 'y.png' }, 'agent')).status, 403);
      assert.equal((await call('PATCH', '/api/projects/ai-proj', { archived: true }, 'agent')).status, 403);
      assert.equal((await call('PATCH', '/api/projects/ai-proj', { description: 'Agent ok' }, 'agent')).status, 200);

      const badTraversal = await call('GET', '/api/projects/..%2Fsecret');
      assert.equal(badTraversal.status, 400);

      // Atomic rename updates slug + title + description + tags in one request
      const renRes = await call('POST', '/api/projects/ai-proj/rename', {
        slug: 'ai-proj-v2',
        title: 'AI Renamed',
        description: 'Mô tả mới'.normalize('NFD'),
        tags: ['renamed', 'v2'],
      });
      assert.equal(renRes.status, 200);
      assert.equal(renRes.payload.project.projectId, 'ai-proj-v2');
      assert.equal(renRes.payload.project.title, 'AI Renamed');
      assert.equal(renRes.payload.project.description, 'Mô tả mới'.normalize('NFC'));
      assert.deepEqual(renRes.payload.project.tags, ['renamed', 'v2']);
    });
  });

  it('rolls back cleanly on fault-injected I/O failures in createProject, cloneProject, renameProject, and restoreCheckpoint', async () => {
    await withTempWorkspace(async (root) => {
      const store = new ProjectStore({ workspaceRoot: root });
      const origWriteFile = fs.writeFile;

      // 1. createProject cleans up created directory when journal write fails
      fs.writeFile = async (p, ...args) => {
        if (String(p).includes('journal.json.tmp-')) {
          const e = new Error('Simulated disk full on journal write');
          e.code = 'ENOSPC';
          throw e;
        }
        return origWriteFile.call(fs, p, ...args);
      };
      try {
        await assert.rejects(() => store.createProject({ slug: 'fail-create', title: 'Fail Create' }), /Simulated disk full/);
        await assert.rejects(() => fs.stat(path.join(root, 'projects', 'fail-create')));
      } finally {
        fs.writeFile = origWriteFile;
      }

      // Seed healthy project for clone, rename, and restore rollback checks
      await store.createProject({ slug: 'rb-src', title: 'Rollback Source' });
      const srcDir = path.join(root, 'projects', 'rb-src');
      const cp1 = await store.createCheckpoint('rb-src', { name: 'Initial' });
      await fs.writeFile(path.join(srcDir, 'extra-keep.json'), '{"keep":"orig"}', 'utf8');
      await fs.writeFile(path.join(srcDir, 'scene.js'), '// modified scene\n', 'utf8');
      const origManifest = await fs.readFile(path.join(srcDir, 'fremion.project.json'), 'utf8');
      const origJournal = await fs.readFile(path.join(srcDir, '.fremion', 'journal.json'), 'utf8');

      // 2. cloneProject cleans up destination directory on write failure
      fs.writeFile = async (p, ...args) => {
        if (String(p).includes('rb-clone') && String(p).includes('journal.json.tmp-')) {
          throw new Error('Simulated clone failure');
        }
        return origWriteFile.call(fs, p, ...args);
      };
      try {
        await assert.rejects(() => store.cloneProject('rb-src', { slug: 'rb-clone' }), /Simulated clone failure/);
        await assert.rejects(() => fs.stat(path.join(root, 'projects', 'rb-clone')));
      } finally {
        fs.writeFile = origWriteFile;
      }

      // 3. renameProject rolls back directory, manifest, and journal when journal write fails after rename
      fs.writeFile = async (p, ...args) => {
        if (String(p).includes('rb-dst') && String(p).includes('journal.json.tmp-')) {
          throw new Error('Simulated rename journal failure');
        }
        return origWriteFile.call(fs, p, ...args);
      };
      try {
        await assert.rejects(() => store.renameProject('rb-src', { slug: 'rb-dst', title: 'Should Roll Back' }), /Simulated rename journal failure/);
        await assert.rejects(() => fs.stat(path.join(root, 'projects', 'rb-dst')));
        assert.equal(await fs.readFile(path.join(srcDir, 'fremion.project.json'), 'utf8'), origManifest);
        assert.equal(await fs.readFile(path.join(srcDir, '.fremion', 'journal.json'), 'utf8'), origJournal);
      } finally {
        fs.writeFile = origWriteFile;
      }

      // 4. restoreCheckpoint rolls back deleted extra file, modified scene.js, and journal when write fails mid-restore
      let failRestoreOnce = true;
      fs.writeFile = async (p, ...args) => {
        if (failRestoreOnce && String(p).includes(`${path.sep}rb-src${path.sep}scene.js.tmp-`)) {
          failRestoreOnce = false;
          throw new Error('Simulated restore write failure');
        }
        return origWriteFile.call(fs, p, ...args);
      };
      try {
        await assert.rejects(() => store.restoreCheckpoint('rb-src', { checkpointId: cp1.id }), /Simulated restore write failure/);
        assert.equal(await fs.readFile(path.join(srcDir, 'extra-keep.json'), 'utf8'), '{"keep":"orig"}');
        assert.equal(await fs.readFile(path.join(srcDir, 'scene.js'), 'utf8'), '// modified scene\n');
        assert.equal(await fs.readFile(path.join(srcDir, '.fremion', 'journal.json'), 'utf8'), origJournal);
      } finally {
        fs.writeFile = origWriteFile;
      }
    });
  });
});

describe('W12-M2: MCP 10 Resources / 46 Tools Contract', () => {
  it('exposes fremion://projects (10 resources) and 6 studio_project_* tools (46 tools) with version 1.12.1', async () => {
    assert.equal(MCP_SERVER_INFO.version, '1.12.1');
    assert.equal(MCP_RESOURCES.length, 10);
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://projects'));
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://character-motion'));
    assert.equal(MCP_TOOLS.length, 46);
    for (const tool of [
      'studio_project_list',
      'studio_project_create',
      'studio_project_open',
      'studio_project_checkpoint',
      'studio_project_integrity',
      'studio_project_package',
    ]) {
      assert.ok(MCP_TOOLS.some((t) => t.name === tool), `Missing tool ${tool}`);
    }

    const calls = [];
    const mockSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        calls.push({ method: req.method, url: req.url, body, agentHeader: req.headers['x-fremion-agent-token'] });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, method: req.method, url: req.url }));
      });
    });
    await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
    try {
      const port = mockSrv.address().port;
      const dispatcher = createMcpDispatcher({ url: `http://127.0.0.1:${port}`, agentToken: 'tok-test-1234' });
      const resRead = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'fremion://projects' } });
      assert.equal(JSON.parse(resRead.result.contents[0].text).url, '/api/projects');

      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'studio_project_list', arguments: { includeArchived: false } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'studio_project_create', arguments: { title: 'Test AI', template: 'blank' } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'studio_project_open', arguments: { projectId: 'test-ai' } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'studio_project_checkpoint', arguments: { projectId: 'test-ai', action: 'create', name: 'cp1' } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'studio_project_integrity', arguments: { projectId: 'test-ai' } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'studio_project_package', arguments: { projectId: 'test-ai', dryRun: true } } });

      // Invalid schema rejected with -32602
      const bad = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'studio_project_create', arguments: { title: 'X', template: 'nonexistent' } } });
      assert.equal(bad.error.code, -32602);
      const badDiff = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'studio_project_checkpoint', arguments: { projectId: 'test-ai', action: 'diff' } } });
      assert.equal(badDiff.error.code, -32602);
      const badRestore = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'studio_project_checkpoint', arguments: { projectId: 'test-ai', action: 'restore' } } });
      assert.equal(badRestore.error.code, -32602);

      assert.ok(calls.every((c) => c.agentHeader === 'tok-test-1234'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/projects'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/projects/test-ai/open'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/projects/test-ai/checkpoints'));
      assert.ok(calls.some((c) => c.method === 'GET' && c.url === '/api/projects/test-ai/integrity'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/projects/test-ai/package'));
    } finally {
      await new Promise((r) => mockSrv.close(r));
    }
  });
});

describe('W12-M2: Recursive UI & W12 Static Hygiene Gate', () => {
  it('scans ALL files recursively under src/studio/ui/** and src/studio/w12/** for determinism, security, zero Georgia, zero external URLs & i18n parity', async () => {
    const uiFiles = await listFilesRecursive(path.join(REPO_ROOT, 'src', 'studio', 'ui'));
    const w12Files = await listFilesRecursive(path.join(REPO_ROOT, 'src', 'studio', 'w12'));
    assert.ok(uiFiles.some((f) => f.includes(`${path.sep}w12${path.sep}project-home.js`)), 'Must scan nested ui/w12/ files recursively');
    assert.ok(uiFiles.some((f) => f.endsWith('w12.css')), 'Must scan w12.css');

    const unsafeSinkRe = /\.(?:innerHTML|outerHTML|insertAdjacentHTML|cssText)\b|\beval\s*\(|\bnew\s+Function\b|\bdocument\.write\b|\bcreateContextualFragment\b|setAttribute\s*\(\s*['"]on|javascript:|srcdoc/i;
    const extUrlRe = /https?:\/\//i;
    const nodeImportRe = /from\s+['"]node:/;

    for (const file of [...uiFiles, ...w12Files]) {
      const ext = path.extname(file).toLowerCase();
      if (!['.js', '.mjs', '.css', '.html', '.svg', '.webmanifest'].includes(ext)) continue;
      const text = await fs.readFile(file, 'utf8');
      const rel = path.relative(REPO_ROOT, file);

      assert.equal(/\bMath\.random\s*\(/.test(text), false, `${rel} must not contain Math.random(`);
      assert.equal(/\bDate\.now\s*\(/.test(text), false, `${rel} must not contain Date.now(`);
      assert.equal(/\bGeorgia\b/i.test(text), false, `${rel} must not reference Georgia`);
      if (ext === '.js' || ext === '.css' || ext === '.html') {
        assert.equal(extUrlRe.test(text), false, `${rel} must not contain external http(s):// URLs`);
      }
      if (file.startsWith(path.join(REPO_ROOT, 'src', 'studio', 'ui')) && ext === '.js') {
        assert.equal(unsafeSinkRe.test(text), false, `${rel} must not contain unsafe DOM sinks`);
        assert.equal(nodeImportRe.test(text), false, `${rel} must stay browser-safe (no node:* imports)`);
        if (file.includes(`${path.sep}w12${path.sep}`)) {
          assert.equal(/\bstyle\s*:\s*['"]/.test(text), false, `${rel} must use w12.css classes instead of inline style strings`);
        }
      }
    }

    // Verify 1:1 vi/en parity in src/studio/ui/i18n.js and NFC normalization
    const i18nSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'i18n.js'), 'utf8');
    const viStart = i18nSrc.indexOf('  vi: {');
    const enStart = i18nSrc.indexOf('  en: {');
    const dictEnd = i18nSrc.indexOf('\n};', enStart);
    assert.ok(viStart > 0 && enStart > viStart && dictEnd > enStart);
    const keyRe = /^\s*'([^']+)':/gm;
    const viKeys = new Set([...i18nSrc.slice(viStart, enStart).matchAll(keyRe)].map((m) => m[1]));
    const enKeys = new Set([...i18nSrc.slice(enStart, dictEnd).matchAll(keyRe)].map((m) => m[1]));
    const missingInEn = [...viKeys].filter((k) => !enKeys.has(k));
    const missingInVi = [...enKeys].filter((k) => !viKeys.has(k));
    assert.deepEqual(missingInEn, [], `Keys missing in EN: ${missingInEn.join(', ')}`);
    assert.deepEqual(missingInVi, [], `Keys missing in VI: ${missingInVi.join(', ')}`);
    assert.ok(viKeys.has('mode.home'), 'Missing mode.home i18n key');
    assert.ok(viKeys.has('home.masthead'), 'Missing home.masthead i18n key');
    assert.equal(i18nSrc, i18nSrc.normalize('NFC'), 'i18n.js must be NFC normalized');
  });
});
