// Real Chromium workflow for both export buttons. It uses the running dev:studio
// stack (npm run dev:studio) and verifies each downloaded MP4 with FFprobe.
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { launch } from './runtime.mjs';

const cancelOnly = process.argv.includes('--cancel-only');
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';

function probe(file) {
  const result = spawnSync(ffprobe, ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,pix_fmt,avg_frame_rate,nb_read_frames:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, `ffprobe failed: ${result.stderr}`);
  const data = JSON.parse(result.stdout);
  return { stream: data.streams[0], duration: Number(data.format.duration) };
}

async function checkCancellation(page, stage) {
  const id = `cancel-${stage}`;
  const { promise: waitForCancel, resolve: releaseResponse } = Promise.withResolvers();
  let cancellations = 0;
  const requests = '**/api/export**';
  const handle = async route => {
    const method = route.request().method();
    if (method === 'POST') {
      if (stage === 'submitting') await waitForCancel;
      return route.fulfill({ status: 202, json: { id } });
    }
    assert.ok(route.request().url().endsWith(`/api/export/${id}`));
    if (method === 'DELETE') {
      cancellations++;
      return route.fulfill({ json: { state: 'cancelled' } });
    }
    return route.fulfill({ json: { state: 'running', progress: 5, status: 'Rendering the test scene…' } });
  };
  await page.route(requests, handle);
  try {
    await Promise.all([
      page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/export')),
      page.locator('#export').click(),
    ]);
    if (stage === 'rendering') {
      await page.getByText('Rendering the test scene…', { exact: true }).waitFor();
    }
    assert.equal(await page.locator('#export').isDisabled(), true);
    assert.equal(await page.locator('#export-quality').isDisabled(), true);
    assert.equal(await page.locator('input[name="export-scope"]:checked').isDisabled(), true);
    await page.locator('#cancel-export').click();
    if (stage === 'submitting') {
      await page.getByText('Cancelling export…', { exact: true }).waitFor();
      assert.equal(cancellations, 0, 'wait for the job ID before cancelling the upload');
    }
    releaseResponse();
    await page.getByText('Export cancelled.', { exact: true }).waitFor();
    await page.locator('#cancel-export').waitFor({ state: 'hidden' });
    assert.equal(cancellations, 1, 'cancel the accepted job exactly once');
    assert.equal(await page.locator('#export').isDisabled(), false);
    assert.equal(await page.locator('#export-quality').isDisabled(), false);
    assert.equal(await page.locator('input[name="export-scope"]:checked').isDisabled(), false);
    assert.equal(await page.locator('#export-download').isHidden(), true);
    assert.equal(await page.locator('#export-progress').isHidden(), true);
    assert.equal(await page.locator('#export').evaluate(element => element === document.activeElement), true);
    console.log(`Cancelled during ${stage} and restored the export controls and focus.`);
  } finally {
    releaseResponse();
    await page.unroute(requests, handle);
  }
}

const runtime = cancelOnly && !process.env.STUDIO_URL ? await launch() : undefined;
const base = process.env.STUDIO_URL || runtime?.url || 'http://127.0.0.1:5173';
const browser = runtime?.browser ?? await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
const dir = cancelOnly ? undefined : await mkdtemp(resolve(tmpdir(), 'vinny-ui-export-'));
try {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(base + '/');
  await page.waitForFunction(() => window.cameraStudio?.ready, null, { timeout: 60000 });
  await page.locator('[data-tab="export"]').click();
  const background = await page.locator('#export-quality').evaluate(node => getComputedStyle(node).backgroundColor);
  assert.ok(background.match(/\d+/g)?.slice(0, 3).every(value => Number(value) < 80), 'quality select uses a dark background');
  assert.equal(await page.locator('#export-panel').evaluate(node => getComputedStyle(node).colorScheme), 'dark', 'export controls use dark native rendering');

  const cases = cancelOnly ? [] : [
    { scope: 'current', frames: 1800, seconds: 30 },
    { scope: 'all', frames: 1800, seconds: 30 },
  ];
  for (const testCase of cases) {
    await page.locator(`input[name="export-scope"][value="${testCase.scope}"]`).check();
    const downloadPromise = page.waitForEvent('download', { timeout: 300000 });
    await page.locator('#export').click();
    assert.equal(await page.locator('#export').isDisabled(), true, `${testCase.scope} export disables while running`);
    await page.waitForFunction(() => /Ready|failed/.test(document.querySelector('#export-status').textContent), null, { timeout: 240000 });
    const message = await page.locator('#export-status').textContent();
    assert.match(message, /^Ready/, `${testCase.scope} export succeeds: ${message}`);
    assert.equal(await page.locator('#export').isDisabled(), false, `${testCase.scope} export re-enabled`);
    const download = await downloadPromise;
    const file = resolve(dir, download.suggestedFilename());
    await download.saveAs(file);
    assert.ok((await stat(file)).size > 1000, 'downloaded MP4 is not empty');
    const { stream, duration } = probe(file);
    assert.equal(stream.codec_name, 'h264');
    assert.equal(stream.width, 1920);
    assert.equal(stream.height, 1080);
    assert.equal(stream.pix_fmt, 'yuv420p');
    assert.equal(stream.avg_frame_rate, '60/1');
    assert.equal(Number(stream.nb_read_frames), testCase.frames, `${testCase.scope} frame count`);
    assert.ok(Math.abs(duration - testCase.seconds) < 0.01, `${testCase.scope} duration ${duration}`);
    console.log(`${testCase.scope}: ${download.suggestedFilename()} verified (${stream.nb_read_frames} frames, ${duration.toFixed(3)}s)`);
  }
  await checkCancellation(page, 'submitting');
  await checkCancellation(page, 'rendering');
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  console.log('export UI check passed');
} finally {
  try { await (runtime ? runtime.close() : browser.close()); }
  finally { if (dir) await rm(dir, { recursive: true, force: true }); }
}
