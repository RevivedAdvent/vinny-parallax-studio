import { createServer } from 'node:http';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { checkExportTools, exportStoryVideo } from './export-story-video.mjs';
import { validateExportRequest, MAX_PAYLOAD_BYTES } from './export-payload.mjs';

const host = '127.0.0.1';
const defaultOrigins = 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4173,http://localhost:4173';
const JOB_TTL_MS = 10 * 60 * 1000;
const MAX_RENDER_MS = 30 * 60 * 1000;
const MAX_OUTSTANDING_JOBS = 2; // One active renderer and one waiting submission.
const MAX_FINISHED_JOBS = 4;

async function readBody(req, limit) {
  const tooLarge = () => Object.assign(new Error(`Project payload exceeds ${MAX_PAYLOAD_BYTES / 1024 / 1024} MB. Export one scene or reduce the artwork size.`), { status: 413 });
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

function jobStatus(job) {
  const { progress, status, phase, state, encoder, encoderSettings } = job;
  return { progress, status, phase, state, ready: state === 'ready', error: state === 'failed', encoder, encoderSettings };
}

function downloadName(name) {
  const base = basename(name).replace(/\.mp4$/i, '').replace(/[^\w.-]/g, '-').slice(0, 146);
  return `${base || 'story'}.mp4`;
}

export function createExportServer({
  render = exportStoryVideo,
  allowedOrigins = process.env.EXPORT_ALLOWED_ORIGINS || defaultOrigins,
  jobTtlMs = JOB_TTL_MS,
  payloadLimit = MAX_PAYLOAD_BYTES,
} = {}) {
  const origins = new Set(allowedOrigins.split(',').map(origin => origin.trim()).filter(Boolean));
  const jobs = new Map();
  const queue = [];
  const finished = new Set();
  let running, shutdownPromise, receiving = 0;

  function corsHeaders(req) {
    const origin = req.headers.origin;
    if (!origin) return {};
    if (!origins.has(origin)) return null;
    return { 'access-control-allow-origin': origin, vary: 'Origin' };
  }

  function send(req, res, status, value, extra = {}) {
    if (res.destroyed) return;
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...corsHeaders(req), ...extra });
    res.end(JSON.stringify(value));
  }

  async function removeFiles(job) {
    if (job.dir) await rm(job.dir, { recursive: true, force: true, maxRetries: 3 }).catch(error => console.error('[export cleanup]', error));
  }

  function discardJob(job) {
    clearTimeout(job.expiry);
    jobs.delete(job.id);
    finished.delete(job);
    return removeFiles(job);
  }

  function finishJob(job) {
    if (shutdownPromise) return;
    finished.add(job);
    job.expiry = setTimeout(() => void discardJob(job), jobTtlMs);
    job.expiry.unref();
    if (finished.size > MAX_FINISHED_JOBS) void discardJob(finished.values().next().value);
  }

  async function renderJob(job, request, signal) {
    try {
      job.dir = await mkdtemp(resolve(tmpdir(), 'vinny-export-result-'));
      signal.throwIfAborted();
      const result = await render({
        project: request.project,
        sceneId: request.sceneId,
        quality: request.quality,
        output: resolve(job.dir, `${job.id}.mp4`),
        signal,
        onPhase: (phase, index, total) => {
          if (job.state !== 'running' || phase === 'ready') return;
          job.phase = phase;
          job.status = {
            preparing: 'Preparing export…',
            resolving: 'Resolving artwork…',
            rendering: total > 1 ? `Rendering scene ${index} of ${total}…` : 'Rendering scene…',
            encoding: 'Encoding H.264 video…',
            verifying: 'Verifying MP4 with FFprobe…',
          }[phase] ?? job.status;
        },
      });
      signal.throwIfAborted();
      job.progress = 100;
      job.status = 'Video ready';
      job.phase = job.state = 'ready';
      job.file = result.output;
      job.filename = downloadName(request.filename || result.output);
      job.encoder = result.encoder;
      job.encoderSettings = result.encoderSettings;
    } catch (error) {
      await removeFiles(job);
      if (job.state !== 'cancelled' && !shutdownPromise) {
        job.phase = job.state = 'failed';
        const failure = signal.aborted ? signal.reason : error;
        job.status = failure.name === 'AssetError' ? `Export failed. Unable to load ${failure.layer}. ${failure.reason}.` : `Export failed: ${failure.message}`;
        console.error(`[export ${job.id}]`, failure);
      }
    }
  }

  function runNext() {
    if (running || shutdownPromise || !queue.length) return;
    const { job, request } = queue.shift();
    job.progress = 5;
    job.phase = 'preparing';
    job.state = 'running';
    job.status = 'Preparing export…';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('Rendering exceeded 30 minutes. Try a shorter export.')), MAX_RENDER_MS);
    timeout.unref();
    const done = renderJob(job, request, controller.signal).finally(() => {
      clearTimeout(timeout);
      finishJob(job);
      running = undefined;
      runNext();
    });
    running = { job, controller, done };
  }

  async function submit(req, res) {
    if (shutdownPromise || receiving + queue.length + Number(Boolean(running)) >= MAX_OUTSTANDING_JOBS) {
      return send(req, res, 429, { error: 'Export service is busy. Try again after the current exports finish.' }, { connection: 'close', 'retry-after': '5' });
    }
    let request;
    receiving++;
    try {
      request = validateExportRequest(JSON.parse(await readBody(req, payloadLimit)));
    } catch (error) {
      const message = error instanceof SyntaxError ? 'Request body is not valid JSON' : error.message;
      return send(req, res, error.status ?? 400, { error: message }, error.status === 413 ? { connection: 'close' } : {});
    } finally { receiving--; }
    if (res.destroyed || shutdownPromise) return;
    const id = randomUUID();
    const job = { id, progress: 0, status: 'Waiting for the export service…', phase: 'queued', state: 'queued' };
    jobs.set(id, job);
    queue.push({ job, request });
    send(req, res, 202, { id });
    runNext();
  }

  function cancel(req, res, job) {
    if (job.state === 'queued' || job.state === 'running') {
      job.phase = job.state = 'cancelled';
      job.status = 'Export cancelled';
      if (running?.job === job) running.controller.abort();
      else {
        queue.splice(queue.findIndex(item => item.job === job), 1);
        finishJob(job);
      }
    }
    send(req, res, 200, jobStatus(job));
  }

  async function serveFile(req, res, job) {
    if (!job.file) return send(req, res, 404, { error: 'Export file is not ready' });
    let file;
    try {
      file = await open(job.file);
      const { size } = await file.stat();
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': size, 'content-disposition': `attachment; filename="${job.filename}"`, 'cache-control': 'no-store', ...corsHeaders(req) });
      await pipeline(file.createReadStream({ autoClose: false }), res);
    } catch (error) {
      if (!res.headersSent) send(req, res, 410, { error: 'Export file has expired. Run the export again.' });
      else if (!res.destroyed) res.destroy(error);
    } finally { await file?.close(); }
  }

  const server = createServer({ requestTimeout: 120000 }, async (req, res) => {
    try {
      const cors = corsHeaders(req);
      if (cors === null) return send(req, res, 403, { error: 'Origin not allowed' });
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS', 'access-control-allow-headers': 'content-type', ...cors });
        return res.end();
      }
      if (req.method === 'POST' && req.url === '/api/export') return await submit(req, res);
      const path = req.url?.match(/^\/api\/export\/([\w-]+)(\/file)?$/);
      if (path) {
        const job = jobs.get(path[1]);
        if (!job) return send(req, res, 404, { error: 'Export not found' });
        if (req.method === 'GET') {
          if (path[2]) return await serveFile(req, res, job);
          return send(req, res, 200, jobStatus(job));
        }
        if (req.method === 'DELETE' && !path[2]) return cancel(req, res, job);
      }
      send(req, res, 404, { error: 'Not found' });
    } catch (error) {
      console.error('[export-server]', error);
      if (!res.headersSent) send(req, res, 500, { error: 'Export service error' });
      else if (!res.destroyed) res.destroy(error);
    }
  });

  function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    const closed = new Promise(done => server.close(() => done()));
    shutdownPromise = (async () => {
      queue.length = 0;
      server.closeAllConnections();
      running?.controller.abort();
      await running?.done;
      await closed;
      await Promise.all([...jobs.values()].map(discardJob));
    })();
    return shutdownPromise;
  }

  return { server, shutdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--check')) {
    const { chromium } = await import('playwright');
    const { encoder } = await checkExportTools();
    const browser = await chromium.launch();
    await browser.close();
    console.log(`MP4 prerequisites available (Chromium, FFmpeg with ${encoder}, FFprobe).`);
  } else {
    const port = Number(process.env.EXPORT_PORT || 4179);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('EXPORT_PORT must be an integer between 1 and 65535.');
    const { server, shutdown } = createExportServer();
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Stop the other process or set EXPORT_PORT.` : `Export service failed: ${error.message}`);
      process.exitCode = 1;
    });
    server.listen(port, host, () => console.log(`Local MP4 export service listening on http://${host}:${port}`));
  }
}
