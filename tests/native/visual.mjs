// Visual baselines and mobile emulation against any running Obsidian reachable over CDP: a live
// test window on Windows/macOS or the headless Linux harness. Suite-owned fixtures only; the
// window size, settings, mobile mode and fixture notes are restored afterwards.
//
// Usage: node tests/native/visual.mjs --cdp-endpoint=http://127.0.0.1:9222 [--vault=NAME]
//          [--only=visual,mobile] [--update-baselines] [--report-dir=DIR]
// Start Obsidian with --remote-debugging-port=9222 to expose CDP. Exit 0 Passed, 1 Failed, 2 Blocked.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = name => argv.includes(`--${name}`);
const option = (key, fallback) => argv.find(v => v.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const endpoint = option('cdp-endpoint', process.env.OBSIDIAN_CDP_ENDPOINT);
const vault = option('vault', null);
const only = new Set(option('only', 'visual,mobile').split(','));
const reportDir = option('report-dir', join(tmpdir(), `review-visual-${Date.now()}`));
const pluginId = JSON.parse(readFileSync(join(here, '../../manifest.json'), 'utf8')).id;
// Fixed root (shown truncated in the layout under test); refuses to run if it already exists.
const root = '_review-visual';
const folder = `${root}/Projects and research/Long folder names for layout checks/Tutorials and scripts`;
const results = [];
const record = (name, status, detail = '') => { results.push({ name, status, detail }); process.stdout.write(`${status}: ${name}${detail ? ` — ${detail}` : ''}\n`); };
const blocked = message => Object.assign(new Error(message), { blocked: true });

async function attach() {
  if (!endpoint) throw blocked('pass --cdp-endpoint (start Obsidian with --remote-debugging-port)');
  const browser = await chromium.connectOverCDP(endpoint);
  for (const page of browser.contexts().flatMap(c => c.pages())) {
    if (!page.url().startsWith('app://')) continue;
    if (!vault || (await page.title()).includes(` - ${vault} - `)) return { browser, page };
  }
  throw blocked(`no Obsidian window${vault ? ` for vault ${vault}` : ''} at ${endpoint}`);
}

// Baselines depend on fonts, scale and the Obsidian build, so they are keyed by platform and version.
async function compareShot(page, name, locator, key) {
  mkdirSync(reportDir, { recursive: true });
  const actual = join(reportDir, `${name}.png`);
  const baselineDir = join(here, 'baselines', key);
  const baseline = join(baselineDir, `${name}.png`);
  await locator.screenshot({ path: actual, animations: 'disabled', mask: [page.locator('.review-details-last-reviewed')], maskColor: '#ff00ff' });
  if (flag('update-baselines') || !existsSync(baseline)) {
    mkdirSync(baselineDir, { recursive: true });
    copyFileSync(actual, baseline);
    return record(`visual ${name}`, 'Blocked', `baseline written to baselines/${key}; review it and rerun`);
  }
  const [a, b] = [actual, baseline].map(f => PNG.sync.read(readFileSync(f)));
  if (a.width !== b.width || a.height !== b.height) return record(`visual ${name}`, 'Failed', `size ${a.width}x${a.height}, baseline ${b.width}x${b.height}`);
  const diff = new PNG({ width: a.width, height: a.height });
  const pixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0.1 });
  if (!pixels) return record(`visual ${name}`, 'Passed');
  writeFileSync(join(reportDir, `${name}.diff.png`), PNG.sync.write(diff));
  record(`visual ${name}`, 'Failed', `${pixels} differing pixels; see ${name}.diff.png`);
}

const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const setWindow = (page, bounds) => page.evaluate(b => window.require('electron').remote.getCurrentWindow().setBounds(b), bounds);

// Fixture reviewed 50 days ago with a 7-day folder rule: "Overdue · 43 days" on any date.
async function runVisual(page, key) {
  const reviewed = dayKey(new Date(Date.now() - 50 * 864e5));
  await page.evaluate(async ({ id, folder, reviewed }) => {
    const plugin = app.plugins.plugins[id];
    plugin.settings.folderIntervals.push({ folder, days: 7 });
    await plugin.saveSettings();
    plugin.refreshReviewState?.();
    await app.vault.createFolder(folder).catch(() => {});
    const file = await app.vault.create(`${folder}/Fixture.md`, `---\nreviewed: ${reviewed}\n---\n# Fixture\n\nVisual fixture.\n`);
    await app.workspace.getLeaf(false).openFile(file);
  }, { id: pluginId, folder, reviewed });
  await page.waitForFunction(() => document.querySelector('.review-status-bar:not(.review-hidden)')?.textContent.includes('Overdue'), null, { timeout: 15000 });
  for (const [name, width] of [['details-1440', 1440], ['details-420', 420]]) {
    await setWindow(page, { x: 0, y: 0, width, height: 900 });
    await delay(400);
    await page.locator('.review-status-bar').click();
    const popover = page.locator('.review-details-popover:not([aria-hidden])');
    await popover.waitFor({ timeout: 5000 });
    await popover.locator('summary').click();
    await popover.locator('.review-details-folder-days').waitFor({ timeout: 5000 });
    await delay(200);
    await compareShot(page, name, popover, key);
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'detached', timeout: 5000 });
  }
}

async function runMobile(page, errors) {
  const before = errors.length;
  await setWindow(page, { x: 0, y: 0, width: 400, height: 860 });
  await page.evaluate(() => app.emulateMobile(true));
  await page.waitForFunction(id => document.body.classList.contains('is-mobile') && window.app?.workspace?.layoutReady && !!window.app.plugins?.plugins[id], pluginId, { timeout: 30000 });
  const state = await page.evaluate(async ({ id, root }) => {
    await app.vault.createFolder(`${root}/Mobile`).catch(() => {});
    const file = await app.vault.create(`${root}/Mobile/Mark.md`, '---\nkeep: unchanged\n---\n# Mobile\n');
    await app.workspace.getLeaf(false).openFile(file);
    // The metadata cache can lag behind after a busy suite: wait until it sees the note first.
    for (let i = 0; i < 150 && app.metadataCache.getFileCache(file)?.frontmatter?.keep !== 'unchanged'; i++) await new Promise(r => setTimeout(r, 100));
    app.commands.executeCommandById(`${id}:mark-current`);
    for (let i = 0; i < 150 && !app.metadataCache.getFileCache(file)?.frontmatter?.reviewed; i++) await new Promise(r => setTimeout(r, 100));
    const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
    const diag = { disk: (await app.vault.read(file)).slice(0, 120), cache: JSON.stringify(app.metadataCache.getFileCache(file)?.frontmatter ?? null), same: app.vault.getAbstractFileByPath(file.path) === file, active: app.workspace.getActiveFile()?.path };
    return { missing: ['open-random', 'mark-current'].map(c => `${id}:${c}`).filter(c => !app.commands.commands[c]), reviewed: fm.reviewed, keep: fm.keep, diag };
  }, { id: pluginId, root });
  mkdirSync(reportDir, { recursive: true });
  await page.screenshot({ path: join(reportDir, 'mobile.png') });
  const problems = [];
  if (state.missing.length) problems.push(`commands missing: ${state.missing.join(', ')}`);
  if (state.reviewed !== dayKey(new Date())) problems.push(`mark-current wrote ${state.reviewed ?? 'nothing'}, expected ${dayKey(new Date())}`);
  if (state.keep !== 'unchanged') problems.push('unrelated frontmatter changed');
  if (problems.length) problems.push(`diagnostics ${JSON.stringify(state.diag)}`);
  if (errors.length > before) problems.push(`${errors.length - before} console error(s): ${errors.slice(before, before + 3).join(' | ')}`);
  record('mobile emulation: plugin loads, commands work, no errors', problems.length ? 'Failed' : 'Passed', problems.join('; '));
}

let browser, page, bounds, exit = 0;
const errors = [];
try {
  ({ browser, page } = await attach());
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const pre = await page.evaluate(({ id, root }) => ({
    loaded: !!app.plugins.plugins[id], taken: !!app.vault.getAbstractFileByPath(root), mobile: document.body.classList.contains('is-mobile'),
    version: (() => { try { return window.require('electron').ipcRenderer.sendSync('version'); } catch { return 'unknown'; } })(),
  }), { id: pluginId, root });
  if (!pre.loaded) throw blocked(`plugin ${pluginId} is not loaded in this window`);
  if (pre.taken) throw blocked(`${root} already exists in the vault; inspect and remove it before rerunning`);
  if (pre.mobile) throw blocked('the window is already in mobile emulation');
  const key = `${process.platform}-${pre.version}`;
  bounds = await page.evaluate(() => window.require('electron').remote.getCurrentWindow().getBounds());
  if (only.has('visual')) await runVisual(page, key);
  if (only.has('mobile')) await runMobile(page, errors);
} catch (error) {
  record('visual suite', error.blocked ? 'Blocked' : 'Failed', error.message);
} finally {
  if (page) { // restore everything the suite touched, even after a failure
    await page.keyboard.press('Escape').catch(() => {});
    // Leaving mobile emulation rebuilds the UI (the page context is replaced): do it alone, then wait.
    if (await page.evaluate(() => document.body.classList.contains('is-mobile')).catch(() => false)) {
      await page.evaluate(() => { app.emulateMobile(false); }).catch(() => {});
      await page.waitForFunction(id => !document.body.classList.contains('is-mobile') && window.app?.workspace?.layoutReady && !!window.app.plugins?.plugins[id], pluginId, { timeout: 30000 })
        .catch(error => record('cleanup', 'Failed', `mobile emulation did not switch off: ${error.message}`));
    }
    await page.evaluate(async ({ id, root, bounds }) => {
      const plugin = app.plugins.plugins[id];
      if (plugin) {
        plugin.settings.folderIntervals = plugin.settings.folderIntervals.filter(r => !(r.folder === root || r.folder.startsWith(`${root}/`)));
        await plugin.saveSettings();
      }
      const owned = app.vault.getAbstractFileByPath(root);
      if (owned) await app.vault.delete(owned, true);
      if (bounds) window.require('electron').remote.getCurrentWindow().setBounds(bounds);
    }, { id: pluginId, root, bounds }).catch(error => record('cleanup', 'Failed', error.message));
  }
  await browser?.close().catch(() => {});
  const statuses = results.map(r => r.status);
  const overall = statuses.includes('Failed') ? 'Failed' : statuses.includes('Blocked') ? 'Blocked' : 'Passed';
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(join(reportDir, 'visual.json'), JSON.stringify({ overall, results }, null, 1));
  process.stdout.write(`${overall} — visual report: ${reportDir}\n`);
  exit = { Passed: 0, Failed: 1, Blocked: 2 }[overall];
}
process.exit(exit);
