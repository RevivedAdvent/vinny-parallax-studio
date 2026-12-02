import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launch, projectRoot } from './runtime.mjs';

const runtime = await launch();
const output = resolve(projectRoot, 'output/ui-polish');
const workspaces = ['story', 'arrange', 'animate', 'parallax', 'atmosphere', 'effects', 'export'];

async function open(context) {
  const page = await context.newPage();
  await page.goto(runtime.url);
  await page.waitForFunction(() => window.cameraStudio?.ready);
  assert.equal(await page.locator('#save-status').textContent(), 'Not saved yet');
  return page;
}

async function assertFits(page, workspace) {
  // A compact panel switch can resize the preview. Wait for the canvas sizing
  // applied by ResizeObserver before comparing the painted layout.
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#canvas-host canvas');
    if (!canvas) return false;
    const { width, height } = canvas.getBoundingClientRect();
    return height > 0 && Math.abs(width / height - canvas.width / canvas.height) < 0.01;
  }, undefined, { timeout: 5_000 }).catch(error => {
    throw new Error(`${workspace} preview did not settle at its composition aspect ratio`, { cause: error });
  });
  const sizes = await page.evaluate(() => {
    const bounds = element => element.getBoundingClientRect();
    const viewer = bounds(document.querySelector('#viewer'));
    const canvas = bounds(document.querySelector('#canvas-host canvas'));
    return {
      width: document.documentElement.clientWidth,
      body: document.documentElement.scrollWidth,
      viewerRight: viewer.right,
      aspectRatio: canvas.width / canvas.height,
    };
  });
  assert.ok(sizes.body <= sizes.width + 1, `${workspace} has document overflow: ${JSON.stringify(sizes)}`);
  assert.ok(sizes.viewerRight <= sizes.width + 1, `${workspace} viewer fits`);
  assert.ok(Math.abs(sizes.aspectRatio - 16 / 9) < 0.01, `${workspace} preserves composition aspect ratio`);
}

try {
  await mkdir(output, { recursive: true });
  const desktop = await runtime.browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await open(desktop);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.screenshot({ path: resolve(output, 'blank.png') });
  await page.locator('[data-tab=story]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('[data-tab=arrange]').evaluate(button => button === document.activeElement), true);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-tab=arrange]').getAttribute('aria-current'), 'page');

  const menu = page.locator('.project-menu summary');
  await menu.click();
  await page.locator('#example').focus();
  await page.keyboard.press('Escape');
  assert.equal(await menu.evaluate(element => document.activeElement === element && !element.parentElement.open), true);
  await page.locator('#empty-example').click();
  await page.waitForFunction(() => document.querySelectorAll('.layer-row').length === 4
    && document.querySelector('#empty-view').hidden);
  const section = page.locator('.layer-row').first();
  await section.locator('.layer-name').click();
  await page.screenshot({ path: resolve(output, 'arrange.png') });
  const layerMenu = section.locator('.layer-menu');
  await layerMenu.click();
  assert.equal(await layerMenu.getAttribute('aria-expanded'), 'true');
  const firstItem = await page.evaluate(() => document.activeElement.textContent);
  await page.keyboard.press('ArrowDown');
  assert.notEqual(await page.evaluate(() => document.activeElement.textContent), firstItem);
  await page.keyboard.press('Escape');
  assert.equal(await layerMenu.evaluate(button => button === document.activeElement), true);

  await page.locator('#play').focus();
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Pause');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Play');
  assert.match(await page.locator('#scrub').getAttribute('aria-valuetext'), /of 30\.00 seconds/);

  await page.locator('[data-tab=animate]').click();
  await page.locator('#camera-basic-moves summary').click();
  await page.locator('[data-preset=push]').press('Enter');
  assert.equal(await page.locator('#context-inspector:focus').count(), 1, 'keyboard opens the effect inspector with focus');
  await page.locator('#effect-form button[type=submit]').click();
  await page.locator('[data-tab=effects]').click();
  await page.locator('.timeline-row[data-move]').waitFor();
  await page.screenshot({ path: resolve(output, 'timeline.png') });
  await page.locator('[data-tab=story]').click();
  await page.locator('#scene-duration').fill('1');
  await page.locator('#scene-duration').dispatchEvent('change');
  assert.equal(await page.locator('#scene-duration').getAttribute('aria-invalid'), 'true');
  assert.match(await page.locator('#scene-duration-error').textContent(), /Push-in.*ends at 3\.00 seconds/);
  await page.locator('#scene-timing-link').click();
  assert.equal(await page.locator('.timeline-bar:focus').count(), 1);

  await page.setViewportSize({width:900,height:750});
  await page.locator('[data-tab=atmosphere]').click();
  await page.locator('#atmosphere-categories [data-atmosphere=fog]').click();
  assert.equal(await page.locator('#show-inspector').getAttribute('aria-expanded'), 'true');
  await page.locator('#atmosphere-inspector form').waitFor();
  assert.equal(await page.locator('#context-inspector:focus').count(), 1, 'compact catalogue sends focus to the inspector');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#show-inspector').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#show-inspector:focus').count(), 1, 'closing the compact inspector restores focus');
  await page.locator('#show-inspector').click();
  await assertFits(page, 'tablet Atmosphere');
  await page.screenshot({ path: resolve(output, 'tablet-atmosphere.png') });
  await page.setViewportSize({width:1440,height:900});

  await menu.click();
  const downloaded = page.waitForEvent('download');
  await page.locator('#download-project').click();
  const backup = await downloaded;
  const backupPath = resolve(output, 'backup.story.json');
  await backup.saveAs(backupPath);
  const data = JSON.parse(await readFile(backupPath, 'utf8'));
  assert.equal(data.format, 'storystudio-portable');
  assert.equal(data.project.scenes[0].layers.length, 4);
  assert.ok(data.project.scenes[0].layers.every(layer => layer.asset.startsWith('data:image/png;')));
  await page.locator('#project-file').setInputFiles(backupPath);
  await page.waitForFunction(() => document.querySelector('#header-project').textContent.endsWith('(imported)'));

  await page.locator('[data-tab=export]').click();
  let resumeExport;
  const pendingExport = new Promise(resolve => { resumeExport = resolve; });
  await page.route('**/api/export', async route => {
    await pendingExport;
    await route.abort('failed');
  });
  await page.locator('#export').click();
  assert.equal(await page.locator('#export-quality').isDisabled(), true);
  assert.equal(await page.getByRole('radio', { name: 'All scenes' }).isDisabled(), true);
  assert.match(await page.locator('#export-job').textContent(), /Standard quality/);
  resumeExport();
  await page.waitForFunction(() => document.querySelector('#export-status').textContent.startsWith('Export failed'));
  assert.equal(await page.locator('#export-quality').isEnabled(), true);
  await page.screenshot({ path: resolve(output, 'export-failure.png') });
  assert.deepEqual(errors, []);
  await desktop.close();

  const phone = await runtime.browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
  });
  const mobile = await open(phone);
  mobile.on('pageerror', error => errors.push(error.message));
  await mobile.setViewportSize({ width: 320, height: 740 });
  const longTitle = 'Illustrated Story — ' + 'A very long project name '.repeat(12).trim();
  mobile.once('dialog', dialog => dialog.accept(longTitle));
  await mobile.locator('#new-project').tap();
  await mobile.waitForFunction(title => document.querySelector('#header-project').textContent === title, longTitle);
  const [chooser] = await Promise.all([
    mobile.waitForEvent('filechooser'),
    mobile.locator('#preview-import').tap(),
  ]);
  assert.equal(await mobile.locator('[data-tab=arrange]').getAttribute('aria-current'), 'page');
  await chooser.setFiles(resolve(projectRoot, 'test-images/01-background.png'));
  await mobile.waitForFunction(() => document.querySelectorAll('.layer-row').length === 1);
  await assertFits(mobile, '320px Arrange with a long project name');
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.locator('.project-menu summary').tap();
  await mobile.locator('#example').tap();
  await mobile.waitForFunction(() => document.querySelectorAll('.layer-row').length === 4 && document.querySelector('#empty-view').hidden);
  assert.equal(await mobile.locator('.project-menu').evaluate(element => element.open), false);

  const nav = mobile.locator('.workspace-nav');
  const navBox = await nav.boundingBox();
  const y = Math.round(navBox.y + navBox.height / 2);
  const cdp = await phone.newCDPSession(mobile);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 355, y }] });
  for (const x of [310, 258, 206, 154, 102, 50]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await mobile.waitForFunction(() => document.querySelector('.workspace-nav').scrollLeft > 100);
  assert.equal(await mobile.evaluate(() => scrollX), 0);

  for (const width of [390, 320, 768, 900]) {
    await mobile.setViewportSize({ width, height: 844 });
    for (const workspace of workspaces) {
      await mobile.locator(`[data-tab=${workspace}]`).tap();
      await assertFits(mobile, `${width}px ${workspace}`);
    }
  }
  await mobile.setViewportSize({width:390,height:844});
  await mobile.locator('[data-tab=arrange]').tap();
  const firstLayer = mobile.locator('.layer-row').first();
  await firstLayer.locator('.layer-name').tap();
  await mobile.locator('#show-inspector').tap();
  assert.equal(await mobile.locator('#show-controls').getAttribute('aria-expanded'), 'false');
  const stepper = mobile.locator('#properties .number-step').first();
  const stepperBox = await stepper.boundingBox();
  assert.ok(stepperBox.width >= 24 && stepperBox.height >= 24, 'touch stepper hit area');
  const field = mobile.locator('#properties input[type=number]').first();
  const original = await field.inputValue();
  await stepper.tap();
  assert.notEqual(await field.inputValue(), original, 'touch increment works');
  await mobile.locator('#show-controls').tap();
  assert.equal(await firstLayer.locator('.layer-menu').isVisible(), true);
  await mobile.screenshot({ path: resolve(output, 'phone-arrange.png'), fullPage: true });
  assert.deepEqual(errors, []);
  await phone.close();
  console.log('UI checks passed for workspace navigation, keyboard focus, touch targets, timing feedback, project backups, and export recovery.');
} finally { await runtime.close(); }
