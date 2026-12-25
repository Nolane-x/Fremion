import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { createMcpDispatcher } from '../bin/fremion-mcp.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_W12M2_SCREENSHOT_DIR || '';
const BASE_SCENE = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');
const ALT_SCENE = path.join(REPO_ROOT, 'scenes', 'wave5-living-explainer', 'scene.js');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(fn, timeoutMs = 12000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  if (lastErr) throw lastErr;
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

async function maybeSaveScreenshot(cdp, filename) {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(SCREENSHOT_DIR, filename), Buffer.from(res.data, 'base64'));
}

describe('W12-M2: Obsidian Editorial Ledger Project Home UI (Headless Chrome CDP)', () => {
  it('supports /?view=home, /?desktop=1 + SSE open-scene jump, MCP live AI creation, wizard, checkpoints/diff/restore, integrity/relink, package, VI/EN & responsive 1440/1280/800', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m2-ui-'));
    const projectsRoot = path.join(tmpRoot, 'projects');
    const packagesRoot = path.join(tmpRoot, 'packages');
    const registryPath = path.join(tmpRoot, 'sessions.json');
    const srcLinkPath = path.join(tmpRoot, 'src');
    await fs.mkdir(projectsRoot, { recursive: true });
    await fs.mkdir(packagesRoot, { recursive: true });
    await fs.symlink(path.join(REPO_ROOT, 'src'), srcLinkPath, process.platform === 'win32' ? 'junction' : 'dir');

    const srv = await startStudioServer(BASE_SCENE, {
      port: 0,
      host: '127.0.0.1',
      desktopMode: true,
      desktopToken: 'w12m2-desktop-token-1234',
      agentToken: 'w12m2-agent-token-1234',
      projectsRoot,
      packagesRoot,
      sessionRegistryPath: registryPath,
    });

    try {
      // Seed one rich managed project with a checkpoint and one project with a broken asset ref for integrity screenshot
      await srv.projectStore.createProject({
        slug: 'dao-ham-bien-thien',
        title: 'Đạo hàm & Tốc độ biến thiên',
        description: 'Minh họa trực quan đạo hàm với đồ thị Axes và công thức KaTeX.',
        template: 'calculus_riemann',
        tags: ['giải-tích', '1080p60', 'vi'],
        pinned: true,
      });
      await srv.projectStore.createCheckpoint('dao-ham-bien-thien', {
        name: 'Bản chốt hook mở đầu',
        note: 'Khóa bố cục mở đầu và biểu thức đạo hàm.',
      });
      await srv.projectStore.updateProject('dao-ham-bien-thien', {
        title: 'Đạo hàm & Biến thiên (v2)',
        tags: ['giải-tích', '1080p60', 'v2'],
      });
      await srv.projectStore.createCheckpoint('dao-ham-bien-thien', {
        name: 'Nâng cấp tiêu đề v2',
        note: 'Cập nhật tiêu đề và thẻ phân loại.',
      });

      const intProj = await srv.projectStore.createProject({
        slug: 'kiem-dinh-anh',
        title: 'Tư liệu bản đồ Biển Đông',
        description: 'Kiểm định tài nguyên và liên kết lại tệp bị thiếu.',
        template: 'multi_camera',
        tags: ['bản-đồ', 'qa'],
      });
      const intDir = path.join(projectsRoot, intProj.projectId);
      await fs.writeFile(path.join(intDir, 'plate-ok.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'binary');
      await fs.writeFile(path.join(intDir, 'scene.js'), "export const cfg = { src: './plate-missing.png' };\n", 'utf8');

      // Seed a dirty journal entry on a third project? Actually keep clean screenshot first, test journal via API
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        await cdp.setViewport(1440, 900);

        // 1. Default landing with /?view=home
        await cdp.navigate(`${srv.url}/?view=home`);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 20000);
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('#home-project-list .fm-home-row').length >= 2), 10000);
        await sleep(250);

        const initState = await cdp.evaluate(() => ({
          mode: document.documentElement.dataset.fmWorkspaceMode,
          homeVisible: !document.getElementById('project-home-workspace')?.hidden,
          stageHidden: Boolean(document.getElementById('fm-workspace-main')?.hidden),
          hasStageDom: Boolean(document.getElementById('fm-stage')),
          openBtnHidden: Boolean(document.getElementById('open-scene-btn')?.hidden),
          tplCount: document.querySelectorAll('.fm-home-tpl-btn').length,
          tplAboveLegacy: (() => {
            const tpl = document.querySelector('.fm-home-templates');
            const leg = document.getElementById('home-legacy-list');
            if (!tpl || !leg) return false;
            return Boolean(tpl.compareDocumentPosition(leg) & Node.DOCUMENT_POSITION_FOLLOWING);
          })(),
          legacyTitleRole: document.querySelector('#home-legacy-list .fm-home-row-title')?.getAttribute('role') || null,
          sortAria: document.getElementById('home-sort-select')?.getAttribute('aria-label') || '',
          viewToggleAria: document.querySelector('.fm-home-view-toggle')?.getAttribute('aria-label') || '',
          mastheadFont: getComputedStyle(document.querySelector('.fm-home-masthead')).fontFamily,
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
        }));
        assert.equal(initState.mode, 'home');
        assert.equal(initState.homeVisible, true);
        assert.equal(initState.stageHidden, true);
        assert.equal(initState.hasStageDom, true);
        assert.equal(initState.openBtnHidden, false);
        assert.equal(initState.tplCount, 5);
        assert.equal(initState.tplAboveLegacy, true, '5-Template strip must render above legacy scenes list');
        assert.equal(initState.legacyTitleRole, 'button', 'Legacy scene title must be keyboard-accessible button');
        assert.ok(initState.sortAria.length > 0 && initState.viewToggleAria.length > 0);
        assert.match(initState.mastheadFont, /Newsreader/i);
        assert.ok(initState.scrollW <= initState.innerW + 1, `Horizontal overflow at 1440x900: ${initState.scrollW}`);

        // Project with broken asset ref MUST display warning health status before relink
        const intHealthBefore = await cdp.evaluate(() => (
          document.querySelector('[data-project-id="kiem-dinh-anh"] .fm-home-health')?.classList.contains('is-warn')
        ));
        assert.equal(intHealthBefore, true, 'Broken-asset project row must report warning health state before relink');

        // Assert zero console/page errors
        const errsBefore = cdp.getConsoleEvents().filter((e) => e.kind === 'exception' || e.type === 'error');
        assert.equal(errsBefore.length, 0, `Unexpected console errors: ${JSON.stringify(errsBefore)}`);

        // 2. Live AI MCP studio_project_create -> instant SSE appearance in Home ledger!
        const dispatcher = createMcpDispatcher({ url: srv.url, agentToken: 'w12m2-agent-token-1234' });
        const aiCreate = await dispatcher.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'studio_project_create',
            arguments: {
              slug: 'chung-minh-pytago-ai',
              title: 'Chứng minh Pytago (AI Co-Op)',
              template: 'manim_proof',
              tags: ['ai-mcp', 'hình-học'],
            },
          },
        });
        assert.equal(aiCreate.result.isError, undefined);

        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-project-id="chung-minh-pytago-ai"]'))), 8000);
        const aiBadgePresent = await cdp.evaluate(() => {
          const row = document.querySelector('[data-project-id="chung-minh-pytago-ai"]');
          return Boolean(row?.querySelector('.fm-home-badge-ai'));
        });
        assert.equal(aiBadgePresent, true, 'AI-created project row must display live AI badge');
        await sleep(200);

        // Save 1440x900 VI Home Ledger screenshot
        await maybeSaveScreenshot(cdp, 'w12m2_home_1440x900_vi.png');

        // 3. New Project Wizard modal flow: verify initial focus in modal body, Ctrl+K suppression, IME Escape guard & strict manual slug validation
        await cdp.evaluate(() => document.getElementById('home-new-project-btn').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-new-project-modal'))), 5000);
        const modalA11y = await cdp.evaluate(() => {
          const active = document.activeElement;
          const inBody = Boolean(active?.closest?.('.fm-w12-modal-body'));
          // Ctrl+K must NOT open Command Palette while W12 modal is open
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
          const paletteOpen = Boolean(document.querySelector('.fm-palette-backdrop:not([hidden])'));
          // IME Escape (keyCode 229) must NOT close modal
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }));
          const stillOpenAfterIme = Boolean(document.getElementById('w12-new-project-modal'));
          // Strict manual slug rejects '../bad' with inline localized error
          const t = document.getElementById('w12-new-title');
          const s = document.getElementById('w12-new-slug');
          t.value = 'Khối cầu 3D Canvas2D';
          s.value = '../bad slug';
          s.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w12-new-submit').click();
          const errVisible = !document.getElementById('w12-new-slug-err')?.hidden;
          return { inBody, paletteOpen, stillOpenAfterIme, errVisible, activeId: active?.id };
        });
        assert.equal(modalA11y.inBody, true, 'Modal must focus first interactive element inside modal body');
        assert.equal(modalA11y.activeId, 'w12-new-title');
        assert.equal(modalA11y.paletteOpen, false, 'Ctrl+K must be suppressed while W12 modal is open');
        assert.equal(modalA11y.stillOpenAfterIme, true, 'IME Escape must not close modal');
        assert.equal(modalA11y.errVisible, true, 'Invalid manual slug must show inline error');

        await cdp.evaluate(() => {
          const s = document.getElementById('w12-new-slug');
          s.value = 'khoi-cau-3d-canvas2d';
          s.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w12-new-template').value = 'mesh_3d';
          document.getElementById('w12-new-submit').click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-project-id="khoi-cau-3d-canvas2d"]'))), 8000);

        // 4. Overflow menu keyboard a11y + Checkpoint History & Structured Diff modal + Focus restoration
        const menuA11y = await cdp.evaluate(() => {
          const btn = document.querySelector('[data-project-menu-btn="dao-ham-bien-thien"]');
          const hasPopup = btn?.getAttribute('aria-haspopup');
          btn.click();
          const firstItem = document.querySelector('.fm-home-menu [role="menuitem"]');
          const focusedFirst = document.activeElement === firstItem;
          document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
          const movedToSecond = document.activeElement === document.querySelectorAll('.fm-home-menu [role="menuitem"]')[1];
          document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
          const backToFirst = document.activeElement === firstItem;
          return { hasPopup, focusedFirst, movedToSecond, backToFirst };
        });
        assert.equal(menuA11y.hasPopup, 'menu');
        assert.equal(menuA11y.focusedFirst, true, 'Menu open must focus first menuitem');
        assert.equal(menuA11y.movedToSecond, true, 'ArrowDown must move menu focus');
        assert.equal(menuA11y.backToFirst, true, 'Home must return focus to first menuitem');
        await cdp.evaluate(() => {
          const items = [...document.querySelectorAll('.fm-home-menu-item')];
          items[0].click(); // Checkpoints & Diff
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('#w12-diff-output table'))), 8000);
        await sleep(180);
        await maybeSaveScreenshot(cdp, 'w12m2_checkpoint_diff_1440x900_vi.png');
        await cdp.evaluate(() => document.querySelector('#w12-history-modal .fm-w12-modal-head button').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-history-modal')), 4000);
        const restoredMenuFocus = await cdp.evaluate(() => (
          document.activeElement?.getAttribute?.('data-project-menu-btn') === 'dao-ham-bien-thien'
        ));
        assert.equal(restoredMenuFocus, true, 'Closing modal launched from overflow menu must restore focus to menu trigger');

        // 5. Integrity Audit & Package Preflight Warning check on broken project, then Relink modal
        await cdp.evaluate(() => document.querySelector('[data-project-menu-btn="kiem-dinh-anh"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-home-menu'))), 4000);
        await cdp.evaluate(() => document.querySelectorAll('.fm-home-menu-item')[2].click()); // Package .tar.gz on broken project
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-package-modal'))), 6000);
        const pkgWarnShown = await cdp.evaluate(() => ({
          hasWarnClass: Boolean(document.getElementById('w12-package-preflight-status')?.classList.contains('fm-w12-note-warn')),
          hasIssues: Boolean(document.getElementById('w12-package-issues')?.children.length > 0),
        }));
        assert.equal(pkgWarnShown.hasWarnClass, true, 'Package modal must surface preflight warning on unhealthy project');
        assert.equal(pkgWarnShown.hasIssues, true, 'Package modal must list integrity issues before build');
        await cdp.evaluate(() => document.querySelector('#w12-package-modal .fm-w12-modal-head button').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-package-modal')), 4000);

        await cdp.evaluate(() => document.querySelector('[data-project-menu-btn="kiem-dinh-anh"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-home-menu'))), 4000);
        await cdp.evaluate(() => {
          const items = [...document.querySelectorAll('.fm-home-menu-item')];
          items[1].click(); // Integrity & Relink
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-integrity-modal'))), 6000);
        await sleep(180);
        await maybeSaveScreenshot(cdp, 'w12m2_integrity_1440x900_vi.png');

        // Perform safe inline relink
        await cdp.evaluate(() => {
          const input = document.querySelector('#w12-integrity-modal .fm-w12-relink-form input');
          input.value = 'plate-ok.png';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('#w12-integrity-modal .fm-w12-relink-form button').click();
        });
        await waitUntil(() => cdp.evaluate(() => {
          const txt = document.getElementById('w12-integrity-modal')?.textContent || '';
          return txt.includes('100/100') || txt.includes('hợp lệ');
        }), 8000);
        await cdp.evaluate(() => document.querySelector('#w12-integrity-modal .fm-w12-modal-head button').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-integrity-modal')), 4000);

        // 6. Package .tar.gz modal flow
        await cdp.evaluate(() => document.querySelector('[data-project-menu-btn="dao-ham-bien-thien"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-home-menu'))), 4000);
        await cdp.evaluate(() => {
          const items = [...document.querySelectorAll('.fm-home-menu-item')];
          items[2].click(); // Package .tar.gz
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-package-build-btn'))), 6000);
        await cdp.evaluate(() => document.getElementById('w12-package-build-btn').click());
        await waitUntil(() => cdp.evaluate(() => (document.getElementById('w12-package-result')?.textContent || '').includes('SHA-256')), 8000);
        await cdp.evaluate(() => document.querySelector('#w12-package-modal .fm-w12-modal-head button').click());

        // 7. 1280x720 EN + single-line toggle check + screenshot
        await cdp.setViewport(1280, 720);
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(220);
        const resp1280 = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const modeToggle = document.getElementById('workspace-mode-toggle').getBoundingClientRect();
          const homeBtn = document.getElementById('mode-home-btn').getBoundingClientRect();
          const stageBtn = document.getElementById('mode-stage-btn').getBoundingClientRect();
          const boardBtn = document.getElementById('mode-board-btn').getBoundingClientRect();
          const dockBtn = document.getElementById('right-dock-toggle-btn')?.getBoundingClientRect();
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            toolbarH: toolbar.height,
            modeRight: modeToggle.right,
            toolbarRight: toolbar.right,
            dockRight: dockBtn ? dockBtn.right : 0,
            sameLine: Math.abs(homeBtn.top - stageBtn.top) <= 2 && Math.abs(stageBtn.top - boardBtn.top) <= 2,
            homeLabel: document.getElementById('mode-home-btn').textContent.trim(),
            masthead: document.querySelector('.fm-home-masthead')?.textContent?.trim(),
          };
        });
        assert.equal(resp1280.homeLabel, 'Home');
        assert.equal(resp1280.masthead, 'Projects');
        assert.equal(resp1280.sameLine, true, 'All 3 mode buttons must stay on one line at 1280x720 EN');
        assert.ok(resp1280.toolbarH <= 56, `Toolbar wrapped at 1280x720: ${resp1280.toolbarH}px`);
        assert.ok(resp1280.modeRight <= resp1280.toolbarRight + 1);
        assert.ok(resp1280.dockRight <= resp1280.toolbarRight + 1, `Right dock toggle clipped at 1280x720: ${resp1280.dockRight} > ${resp1280.toolbarRight}`);
        assert.ok(resp1280.scrollW <= resp1280.innerW + 1, `Horizontal overflow at 1280x720 EN: ${resp1280.scrollW}`);
        const hasSingularScene = await cdp.evaluate(() => (
          document.querySelector('[data-project-id="dao-ham-bien-thien"] .fm-home-row-meta')?.textContent?.includes('1 scene')
          && !document.querySelector('[data-project-id="dao-ham-bien-thien"] .fm-home-row-meta')?.textContent?.includes('1 scenes')
        ));
        assert.equal(hasSingularScene, true, 'English metadata must use singular "1 scene"');
        await maybeSaveScreenshot(cdp, 'w12m2_home_1280x720_en.png');

        // 7b. Verify IME-safe search preserves exact <input> DOM node across typing AND live SSE updates
        await cdp.evaluate(() => {
          const input = document.getElementById('home-search-input');
          window.__w12SearchRef = input;
          input.focus();
          input.value = 'Pytago';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        // Trigger live SSE project-updated while search is focused
        await srv.projectStore.createProject({
          slug: 'sse-search-keep',
          title: 'SSE Search Keep',
          template: 'blank',
        });
        await fetch(`${srv.url}/api/projects/sse-search-keep`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-fremion-desktop-token': 'w12m2-desktop-token-1234' },
          body: JSON.stringify({ description: 'ping' }),
        });
        await sleep(250);
        const searchPreserved = await cdp.evaluate(() => {
          const input = document.getElementById('home-search-input');
          const rows = document.querySelectorAll('#home-project-list .fm-home-row').length;
          const sameNode = input === window.__w12SearchRef;
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return { rows, sameNode };
        });
        assert.equal(searchPreserved.rows, 1);
        assert.equal(searchPreserved.sameNode, true, 'Search input DOM node must stay intact while typing and on SSE updates');

        // 7c. Crash recovery banner (exact pendingCount = 1), Recover flow, Clone, Rename (atomic), Archive, Delete modal
        await srv.projectStore.markDirty('kiem-dinh-anh', {
          target: 'fremion.project.json',
          summary: '1 unsaved title tweak',
          snapshot: { manifestPatch: { title: 'Bản đồ Biển Đông (Khôi phục)' } },
        });
        // Reopen Home surface to simulate reopening after unclean shutdown
        await cdp.navigate(`${srv.url}/?view=home`);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true' && Boolean(document.querySelector('.fm-home-recovery'))), 20000);
        await cdp.evaluate(() => document.querySelector('[data-home-filter="recent"]').click());
        await sleep(200);
        const recCheck = await cdp.evaluate(() => ({
          visible: Boolean(document.querySelector('.fm-home-recovery')),
          text: document.querySelector('.fm-home-recovery-desc')?.textContent || '',
        }));
        assert.equal(recCheck.visible, true);
        assert.match(recCheck.text, /\b1\b/, `Expected pendingCount=1 in recovery banner, got: ${recCheck.text}`);
        await cdp.evaluate(() => document.querySelector('.fm-home-recovery-actions .fm-w12-btn-primary').click());
        await waitUntil(() => cdp.evaluate(() => !document.querySelector('.fm-home-recovery')), 8000);
        assert.equal(
          await cdp.evaluate(() => document.querySelector('[data-project-id="kiem-dinh-anh"] .fm-home-row-title')?.textContent),
          'Bản đồ Biển Đông (Khôi phục)',
        );
        await cdp.evaluate(() => document.querySelector('[data-home-filter="all"]').click());

        // Clone -> Archive -> verify in Archived tab -> Delete with typed slug confirmation
        await cdp.evaluate(() => document.querySelector('[data-project-menu-btn="khoi-cau-3d-canvas2d"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-home-menu'))), 4000);
        await cdp.evaluate(() => document.querySelectorAll('.fm-home-menu-item')[4].click()); // Clone
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-project-id="khoi-cau-3d-canvas2d-copy"]'))), 8000);

        // Atomic Rename (slug + description)
        await cdp.evaluate(() => document.querySelector('[data-project-menu-btn="khoi-cau-3d-canvas2d-copy"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-home-menu'))), 4000);
        await cdp.evaluate(() => document.querySelectorAll('.fm-home-menu-item')[3].click()); // Rename / Edit
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-rename-modal'))), 4000);
        await cdp.evaluate(() => {
          document.getElementById('w12-ren-slug').value = 'khoi-cau-renamed';
          document.getElementById('w12-ren-title').value = 'Khối cầu Đã đổi tên';
          document.getElementById('w12-ren-desc').value = 'Mô tả atomic';
          document.querySelector('#w12-rename-modal .fm-w12-btn-primary').click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-project-id="khoi-cau-renamed"]'))), 8000);

        // Archive -> Archived filter tab
        await cdp.evaluate(() => document.querySelector('[data-project-menu-btn="khoi-cau-renamed"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-home-menu'))), 4000);
        await cdp.evaluate(() => document.querySelectorAll('.fm-home-menu-item')[5].click()); // Archive
        await waitUntil(() => cdp.evaluate(() => !document.querySelector('[data-project-id="khoi-cau-renamed"]')), 8000);
        await cdp.evaluate(() => document.querySelector('[data-home-filter="archived"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-project-id="khoi-cau-renamed"]'))), 6000);

        // Safe Delete confirmation modal (disabled until exact slug typed)
        await cdp.evaluate(() => document.querySelector('[data-project-menu-btn="khoi-cau-renamed"]').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-home-menu'))), 4000);
        await cdp.evaluate(() => document.querySelectorAll('.fm-home-menu-item')[6].click()); // Delete
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-delete-modal'))), 4000);
        assert.equal(await cdp.evaluate(() => document.getElementById('w12-del-submit').disabled), true);
        await cdp.evaluate(() => {
          const inp = document.getElementById('w12-del-confirm');
          inp.value = 'khoi-cau-renamed';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w12-del-submit').click();
        });
        await waitUntil(() => cdp.evaluate(() => !document.querySelector('[data-project-id="khoi-cau-renamed"]')), 8000);
        await cdp.evaluate(() => document.querySelector('[data-home-filter="all"]').click());
        await sleep(150);

        // 8. 800x600 VI + single-line toggle check + screenshot
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await cdp.setViewport(800, 600);
        await sleep(220);
        const resp800 = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const modeToggle = document.getElementById('workspace-mode-toggle').getBoundingClientRect();
          const homeBtn = document.getElementById('mode-home-btn').getBoundingClientRect();
          const stageBtn = document.getElementById('mode-stage-btn').getBoundingClientRect();
          const boardBtn = document.getElementById('mode-board-btn').getBoundingClientRect();
          const firstRowRect = document.querySelector('#home-project-list .fm-home-row')?.getBoundingClientRect();
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            modeRight: modeToggle.right,
            toolbarRight: toolbar.right,
            firstRowTop: firstRowRect ? firstRowRect.top : 9999,
            firstRowBottom: firstRowRect ? firstRowRect.bottom : 9999,
            sameLine: Math.abs(homeBtn.top - stageBtn.top) <= 2 && Math.abs(stageBtn.top - boardBtn.top) <= 2,
          };
        });
        assert.equal(resp800.sameLine, true, 'All 3 mode buttons must stay on one line at 800x600 VI');
        assert.ok(resp800.modeRight <= resp800.toolbarRight + 1);
        assert.ok(resp800.scrollW <= resp800.innerW + 1, `Horizontal overflow at 800x600 VI: ${resp800.scrollW}`);
        assert.ok(resp800.firstRowTop < 520 && resp800.firstRowBottom <= 610, `First project row must be visible above the fold at 800x600 (top=${resp800.firstRowTop}, bottom=${resp800.firstRowBottom})`);
        await maybeSaveScreenshot(cdp, 'w12m2_home_800x600_vi.png');

        // 8b. Managed project row Stage AND Board buttons (verify direct Home -> Board with zero transient 'stage' flash)
        await cdp.setViewport(1280, 720);
        await cdp.evaluate(() => {
          window.__fmModeLog = [];
          const obs = new MutationObserver(() => {
            window.__fmModeLog.push(document.documentElement.dataset.fmWorkspaceMode);
          });
          obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-fm-workspace-mode'] });
          window.__fmModeObs = obs;
          window.__fmSceneFetchCount = 0;
          const origFetch = window.fetch;
          window.__fmOrigFetch = origFetch;
          window.fetch = function (url, ...rest) {
            if (typeof url === 'string' && url.split('?')[0] === '/api/scene') {
              window.__fmSceneFetchCount += 1;
            }
            return origFetch.call(this, url, ...rest);
          };
          const boardBtn = document.querySelectorAll('[data-project-id="dao-ham-bien-thien"] .fm-home-row-actions button')[2];
          boardBtn.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'board'), 12000);
        await sleep(300);
        const boardTransition = await cdp.evaluate(() => {
          window.__fmModeObs?.disconnect();
          if (window.__fmOrigFetch) {
            window.fetch = window.__fmOrigFetch;
            delete window.__fmOrigFetch;
          }
          return {
            mode: document.documentElement.dataset.fmWorkspaceMode,
            log: window.__fmModeLog || [],
            sceneFetchCount: window.__fmSceneFetchCount,
          };
        });
        assert.equal(boardTransition.mode, 'board');
        assert.equal(boardTransition.log.includes('stage'), false, `Home -> Board must not flash 'stage' mode: ${JSON.stringify(boardTransition.log)}`);
        assert.equal(boardTransition.sceneFetchCount, 1, `Home -> Board must fetch /api/scene exactly once (got ${boardTransition.sceneFetchCount})`);

        // Switch back to Home and click Stage on managed project row
        await cdp.evaluate(() => document.getElementById('mode-home-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'home'), 6000);
        await cdp.evaluate(() => {
          const stageBtn = document.querySelectorAll('[data-project-id="chung-minh-pytago-ai"] .fm-home-row-actions button')[1];
          stageBtn.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'stage'), 12000);
        await sleep(400);
        // Reset active scene to BASE_SCENE before step 9 (/?desktop=1)
        await fetch(`${srv.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': 'w12m2-desktop-token-1234',
          },
          body: JSON.stringify({ scenePath: BASE_SCENE }),
        });

        // 9. /?desktop=1 lands on Home + /api/desktop/open-scene SSE switches to Stage!
        await cdp.setViewport(1280, 720);
        await cdp.navigate(`${srv.url}/?desktop=1`);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 20000);
        const desktopInit = await cdp.evaluate(() => ({
          mode: document.documentElement.dataset.fmWorkspaceMode,
          openBtnHidden: Boolean(document.getElementById('open-scene-btn')?.hidden),
        }));
        assert.equal(desktopInit.mode, 'home');
        assert.equal(desktopInit.openBtnHidden, false);

        const openRes = await fetch(`${srv.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': 'w12m2-desktop-token-1234',
          },
          body: JSON.stringify({ scenePath: ALT_SCENE }),
        });
        assert.equal(openRes.status, 200);
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'stage'
          && document.getElementById('scene-title')?.textContent?.includes('wave5')
        )), 12000);

        // 10. Switch back to lightweight BASE_SCENE and verify explicit scene param stays in Stage mode with #mode-home-btn visible
        await fetch(`${srv.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': 'w12m2-desktop-token-1234',
          },
          body: JSON.stringify({ scenePath: BASE_SCENE }),
        });
        await cdp.navigate(`${srv.url}/?scene=wave1`);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 20000);
        const stageInit = await cdp.evaluate(() => ({
          mode: document.documentElement.dataset.fmWorkspaceMode,
          homeBtnVisible: Boolean(document.getElementById('mode-home-btn') && !document.getElementById('mode-home-btn').hidden),
        }));
        assert.equal(stageInit.mode, 'stage');
        assert.equal(stageInit.homeBtnVisible, true);

        const finalErrs = cdp.getConsoleEvents().filter((e) => e.kind === 'exception' || e.type === 'error');
        assert.equal(finalErrs.length, 0, `Unexpected final console errors: ${JSON.stringify(finalErrs)}`);
      });
    } finally {
      await srv.close();
      await (process.platform === 'win32' ? fs.rmdir(srcLinkPath) : fs.unlink(srcLinkPath)).catch(() => {});
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
