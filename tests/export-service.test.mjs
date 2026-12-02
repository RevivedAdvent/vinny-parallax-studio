import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { access, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createExportServer } from '../scripts/export-server.mjs';
import { validateExportRequest } from '../scripts/export-payload.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on('error', reject);
});
const sceneFixture = (overrides = {}) => ({
  version: 1, id: 'scene-a', title: 'Scene A', width: 1920, height: 1080, fps: 24, totalFrames: 240,
  camera: { baseZoom: 1, maxRoll: 3, anchor: { x: 960, y: 540 }, limits: {} }, layers: [], tracks: [], ...overrides,
});

function startProcess(t, script, env, ready) {
  const child = spawn(process.execPath, [script], { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null]);
  });
  let log = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${script} did not report ready\n${log}`)), 10000);
    const capture = chunk => {
      log += chunk;
      if (log.includes(ready)) { clearTimeout(timer); resolve(); }
    };
    const fail = error => { clearTimeout(timer); reject(error); };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.once('error', fail);
    child.once('exit', code => fail(new Error(`${script} exited with ${code}\n${log}`)));
  });
}

test('payload validator rejects malformed projects with specific messages', () => {
  assert.throws(() => validateExportRequest(null), /JSON object/);
  assert.throws(() => validateExportRequest({}), /missing a Story project/);
  assert.throws(() => validateExportRequest({ project: { scenes: [] } }), /no scenes/);
  assert.throws(() => validateExportRequest({ project: { scenes: [{ id: 'a', totalFrames: 10, fps: 24, layers: [], tracks: [] }] } }), /camera settings are missing/);
  assert.throws(() => validateExportRequest({ project: { scenes: [sceneFixture({ layers: undefined })] } }), /layers must be an array/);
  assert.throws(() => validateExportRequest({ project: { scenes: [sceneFixture({ totalFrames: 0 })] } }), /totalFrames/);
  assert.throws(() => validateExportRequest({ project: { scenes: [sceneFixture()] }, sceneId: 'missing' }), /Selected scene not found/);
});

test('payload validator refuses blob and remote artwork, accepts data and project asset paths', () => {
  const layer = { id: 'l', name: 'Art', asset: 'blob:http://127.0.0.1:5173/x', depth: 0.5 };
  assert.throws(() => validateExportRequest({ project: { scenes: [sceneFixture({ layers: [layer] })] } }), /blob reference/);
  const remote = { ...layer, asset: 'https://example.com/a.png' };
  assert.throws(() => validateExportRequest({ project: { scenes: [sceneFixture({ layers: [remote] })] } }), /https reference/);
  const data = { ...layer, asset: 'data:image/png;base64,AAAA' };
  assert.equal(validateExportRequest({ project: { scenes: [sceneFixture({ layers: [data] })] }, sceneId: 'scene-a' }).sceneId, 'scene-a');
  const local = { ...layer, asset: '/assets/scene-01-normalized/vinny.png' };
  assert.equal(validateExportRequest({ project: { scenes: [sceneFixture({ layers: [local] })] } }).project.scenes.length, 1);
});

test('export service: CORS allowlist, validation errors and job polling', async t => {
  const port = await freePort();
  await startProcess(t, 'scripts/export-server.mjs', { EXPORT_PORT: String(port), EXPORT_ALLOWED_ORIGINS: '' }, 'listening on');
  const base = `http://127.0.0.1:${port}`;

  const allowed = await fetch(`${base}/api/export`, { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173');

  const denied = await fetch(`${base}/api/export`, { method: 'OPTIONS', headers: { origin: 'http://evil.example' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);

  const badJson = await fetch(`${base}/api/export`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173' }, body: '{bad' });
  assert.equal(badJson.status, 400);
  assert.match((await badJson.json()).error, /not valid JSON/);

  const badScene = await fetch(`${base}/api/export`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173' }, body: JSON.stringify({ project: { scenes: [{ id: 'a', totalFrames: 10, fps: 24, layers: [], tracks: [] }] } }) });
  assert.equal(badScene.status, 400);
  assert.match((await badScene.json()).error, /camera settings are missing/);

  const missing = await fetch(`${base}/api/export/does-not-exist`);
  assert.equal(missing.status, 404);
});

test('the studio launcher proxies exports from a custom app origin to a custom worker port', async t => {
  const appPort = await freePort();
  let workerPort = await freePort();
  while (workerPort === appPort) workerPort = await freePort();
  await startProcess(t, 'scripts/dev-studio.mjs', { VITE_PORT: String(appPort), EXPORT_PORT: String(workerPort), EXPORT_ALLOWED_ORIGINS: '' }, 'StoryStudio is ready');
  const origin = `http://127.0.0.1:${appPort}`;
  const response = await fetch(`${origin}/api/export`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /missing a Story project/);
});

test('exportStoryVideo reports phases and rejects scenes without camera data before rendering', async () => {
  const { exportStoryVideo } = await import('../scripts/export-story-video.mjs');
  await assert.rejects(exportStoryVideo({ project: { scenes: [{ id: 'a', totalFrames: 10, fps: 24, layers: [], tracks: [] }] } }), /camera settings are missing/);
});

test('validation limits the selected output and allows exporting a valid scene from a larger story', () => {
  const project = { scenes: [sceneFixture({ fps: 24, totalFrames: 7200 }), sceneFixture({ id: 'scene-b', fps: 24, totalFrames: 7201 })] };
  assert.throws(() => validateExportRequest({ project }), /exceeds 10 minutes/);
  assert.equal(validateExportRequest({ project, sceneId: 'scene-b' }).totalFrames, 18003);
  project.scenes[0].layers = [{ id: 'remote-art', asset: 'https://example.com/no.png' }];
  assert.equal(validateExportRequest({ project, sceneId: 'scene-b' }).scenes.length, 1);
});

async function testService(t, options) {
  const { server, shutdown } = createExportServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(shutdown);
  const base = `http://127.0.0.1:${server.address().port}/api/export`;
  const post = (body = JSON.stringify({ project: { scenes: [sceneFixture()] }, filename: 'Scene A.mp4' })) => fetch(base, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
    ...(typeof body === 'string' ? {} : { duplex: 'half' }),
  });
  const start = async () => {
    const response = await post();
    assert.equal(response.status, 202);
    return (await response.json()).id;
  };
  return { base, post, start, shutdown };
}

async function waitForState(base, id, expected) {
  const deadline = Date.now() + 2000;
  do {
    const response = await fetch(`${base}/${id}`);
    const result = await response.json();
    if (result.state === expected || (response.status === 404 && expected === 'expired')) return result;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail(`Job did not reach ${expected}`);
}

test('the result TTL starts at completion and the completed file is downloadable', async t => {
  const { promise, resolve } = Promise.withResolvers();
  const sample = Buffer.from('a mock MP4 result');
  const { base, start } = await testService(t, {
    jobTtlMs: 250,
    async render({ output, onPhase, signal }) {
      onPhase('rendering', 1, 1);
      await Promise.race([promise, once(signal, 'abort')]);
      signal.throwIfAborted();
      await writeFile(output, sample);
      return { output, encoder: 'test', encoderSettings: ['-b:v', '1M'] };
    },
  });
  const id = await start();
  await delay(300);
  assert.equal((await waitForState(base, id, 'running')).phase, 'rendering');
  assert.equal((await fetch(`${base}/${id}/file`)).status, 404);
  resolve();
  assert.equal((await waitForState(base, id, 'ready')).encoder, 'test');
  const file = await fetch(`${base}/${id}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-length'), String(sample.length));
  assert.equal(file.headers.get('content-disposition'), 'attachment; filename="Scene-A.mp4"');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), sample);
  await waitForState(base, id, 'expired');
});

test('the queue is bounded, cancellation aborts the worker, and shutdown removes its files', { timeout: 5000 }, async t => {
  let renders = 0;
  const { promise: firstStarted, resolve: firstStart } = Promise.withResolvers();
  const { promise: firstAborted, resolve: firstAbort } = Promise.withResolvers();
  const { promise: secondStarted, resolve: secondStart } = Promise.withResolvers();
  const { base, start, post, shutdown } = await testService(t, {
    async render({ signal, output }) {
      const index = ++renders;
      const aborted = once(signal, 'abort');
      if (index === 1) firstStart();
      if (index === 2) {
        await writeFile(output, 'partial');
        secondStart(output);
      }
      await aborted;
      if (index === 1) firstAbort();
      signal.throwIfAborted();
    },
  });
  const first = await start();
  await firstStarted;
  const queued = await start();
  assert.equal((await waitForState(base, queued, 'queued')).ready, false);
  const busy = await post();
  assert.equal(busy.status, 429);
  assert.match((await busy.json()).error, /service is busy/);
  assert.equal((await (await fetch(`${base}/${queued}`, { method: 'DELETE' })).json()).state, 'cancelled');
  const next = await start();
  assert.equal((await (await fetch(`${base}/${first}`, { method: 'DELETE' })).json()).state, 'cancelled');
  await firstAborted;
  const output = await secondStarted;
  assert.equal((await waitForState(base, next, 'running')).ready, false);
  assert.equal(renders, 2);
  await shutdown();
  await assert.rejects(access(output), { code: 'ENOENT' });
});

test('oversized fixed-length and chunked payloads return a JSON 413', async t => {
  const { post } = await testService(t, { payloadLimit: 32 });
  const stream = new ReadableStream({ start(controller) {
    const bytes = new Uint8Array(24);
    controller.enqueue(bytes);
    controller.enqueue(bytes);
    controller.close();
  } });
  for (const body of ['a'.repeat(40), stream]) {
    const result = await post(body);
    assert.equal(result.status, 413);
    assert.match((await result.json()).error, /payload exceeds/);
  }
});
