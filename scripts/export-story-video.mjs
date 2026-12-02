import { execFile, spawn } from 'node:child_process';
import { readFile, rm, rename } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { configureCamera } from './camera-runtime.mjs';
import { launch } from './runtime.mjs';
import { resolveLayerAsset, AssetError } from './export-assets.mjs';
import { validateExportRequest } from './export-payload.mjs';
import { EXPORT_FPS } from '../src/export-spec.ts';

const safe = value => String(value || 'video').normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'video';
const run = promisify(execFile);
// standard: the original fast encode (veryfast, CRF 18). high: slower, sharper encode (slow, CRF 14) for social upload.
export const QUALITY_PRESETS = {
  standard: ['-preset', 'veryfast', '-crf', '18'],
  high: ['-preset', 'slow', '-crf', '14'],
};

export async function checkExportTools(signal) {
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg', ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
  let encoders;
  try { ({ stdout: encoders } = await run(ffmpeg, ['-hide_banner', '-encoders'], { signal, timeout: 10000 })); }
  catch { signal?.throwIfAborted(); throw new Error('FFmpeg unavailable; install FFmpeg or set FFMPEG_PATH'); }
  const encoder = /^\s*V\S*\s+libx264\s/m.test(encoders) ? 'libx264' : /^\s*V\S*\s+libopenh264\s/m.test(encoders) ? 'libopenh264' : null;
  if (!encoder) throw new Error('FFmpeg must include libx264 or libopenh264 for H.264 MP4 export');
  try { await run(ffprobe, ['-version'], { signal, timeout: 10000 }); }
  catch { signal?.throwIfAborted(); throw new Error('FFprobe unavailable; install FFprobe or set FFPROBE_PATH'); }
  return { ffmpeg, ffprobe, encoder };
}

export async function exportStoryVideo({ project, sceneId, output, quality = 'standard', signal, onPhase = () => {} }) {
  signal?.throwIfAborted();
  const { scenes, counts, totalFrames: frames } = validateExportRequest({ project, sceneId, quality });
  const selected = sceneId ? scenes[0] : undefined;
  const fps = EXPORT_FPS, width = 1920, height = 1080;
  onPhase('preparing');
  const { ffmpeg, ffprobe, encoder } = await checkExportTools(signal);
  const encoderSettings = encoder === 'libx264' ? QUALITY_PRESETS[quality] : ['-b:v', quality === 'high' ? '20M' : '12M'];
  // Resolve every layer's artwork before any browser is launched. A bad asset fails here,
  // naming the scene and layer, instead of producing a blank or partial video.
  onPhase('resolving');
  const resolvedScenes = [];
  const assets = new Map();
  for (const scene of scenes) {
    const layers = [];
    for (const layer of scene.layers) {
      signal?.throwIfAborted();
      try {
        if (!assets.has(layer.asset)) assets.set(layer.asset, await resolveLayerAsset(layer, { signal }));
        layers.push({ ...layer, asset: assets.get(layer.asset) });
      }
      catch (error) {
        if (error instanceof AssetError) throw new AssetError(`${scene.title ?? scene.id} / ${error.layer}`, error.reason);
        throw error;
      }
    }
    resolvedScenes.push({ ...scene, layers });
  }
  const destination = resolve(output || resolve('output', `${safe(project.title)}_${selected ? safe(selected.title) : 'full-video'}.mp4`));
  const temporary = resolve(dirname(destination), `.${basename(destination)}.${process.pid}.partial.mp4`);
  let runtime, encoderProcess, finished, killDeadline;
  const stopEncoder = () => {
    if (!encoderProcess || encoderProcess.exitCode !== null || encoderProcess.signalCode !== null || killDeadline) return;
    encoderProcess.stdin.destroy();
    encoderProcess.kill();
    killDeadline = setTimeout(() => encoderProcess.kill('SIGKILL'), 1500);
  };
  try {
    // Keep each source scene's FPS and coordinate system. Sample source time at n/60,
    // not a rounded source frame, then resize only the final composed image.
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-vcodec', 'png', '-i', 'pipe:0', '-vf', 'setsar=1', '-r', String(fps), '-fps_mode', 'cfr', '-an', '-c:v', encoder,
      ...encoderSettings, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', temporary];
    runtime = await launch({ signal });
    signal?.throwIfAborted();
    encoderProcess = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    signal?.addEventListener('abort', stopEncoder, { once: true });
    let encoderError, diagnostics = '';
    encoderProcess.stderr.on('data', data => { diagnostics = (diagnostics + data).slice(-16000); });
    encoderProcess.on('error', error => { encoderError = error; });
    encoderProcess.stdin.on('error', error => { encoderError = error; });
    finished = new Promise(resolveDone => encoderProcess.on('close', code => resolveDone(code)));
    for (let i = 0; i < scenes.length; i++) {
      signal?.throwIfAborted();
      onPhase('rendering', i + 1, scenes.length);
      const { page, errors } = await configureCamera(runtime, { config: resolvedScenes[i], intensity: 1 });
      await page.evaluate(({ width, height }) => {
        const output = document.createElement('canvas');
        output.width = width;
        output.height = height;
        window.exportFrame = output;
      }, { width, height });
      for (let n = 0; n < counts[i]; n++) {
        signal?.throwIfAborted();
        if (encoderError) throw new Error(`FFmpeg failed: ${encoderError.message}\n${diagnostics}`);
        const png = await page.evaluate(({ seconds, width, height }) => {
          window.cameraStudio.renderTime(seconds);
          const source = document.querySelector('canvas');
          if (!source) throw new Error('Scene renderer canvas missing');
          const output = window.exportFrame;
          const context = output.getContext('2d');
          if (!context) throw new Error('Frame capture requires a 2D canvas context');
          // Match the studio preview exactly: fit the whole scene inside the video
          // frame and letterbox the remainder. Cropping to fill would silently cut
          // artwork for any scene that is not exactly 16:9.
          const scale = Math.min(width / source.width, height / source.height);
          context.fillStyle = '#000'; context.fillRect(0, 0, width, height);
          context.drawImage(source, (width - source.width * scale) / 2, (height - source.height * scale) / 2, source.width * scale, source.height * scale);
          return output.toDataURL('image/png');
        }, { seconds: Math.min(n / fps, resolvedScenes[i].totalFrames / resolvedScenes[i].fps), width, height });
        await new Promise((resolveWrite, reject) => encoderProcess.stdin.write(Buffer.from(png.split(',')[1], 'base64'), error => error ? reject(error) : resolveWrite()));
      }
      if (errors.length) throw new Error(errors.join('\n'));
      await page.close();
    }
    await runtime.close();
    onPhase('encoding');
    encoderProcess.stdin.end();
    const exitCode = await finished;
    signal?.throwIfAborted();
    if (exitCode !== 0 || encoderError) throw new Error(`FFmpeg exited with code ${exitCode}: ${diagnostics || encoderError?.message}`);
    onPhase('verifying');
    let probe;
    try { probe = await run(ffprobe, ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,avg_frame_rate,nb_read_frames:format=duration', '-of', 'json', temporary], { signal }); }
    catch (error) { signal?.throwIfAborted(); throw new Error(`FFprobe verification failed: ${error.stderr || error.message}`); }
    const metadata = JSON.parse(probe.stdout), stream = metadata.streams?.[0];
    const duration = Number(metadata.format?.duration);
    if (stream?.codec_name !== 'h264' || stream.width !== width || stream.height !== height || stream.avg_frame_rate !== `${fps}/1` || Number(stream.nb_read_frames) !== frames || !Number.isFinite(duration) || Math.abs(duration - frames / fps) > 0.001) throw new Error('Encoded MP4 metadata does not match required dimensions, frame rate or duration');
    signal?.throwIfAborted();
    await rename(temporary, destination);
    onPhase('ready');
    return { output: destination, metadata, frames, duration: frames / fps, encoder, encoderSettings };
  } finally {
    signal?.removeEventListener('abort', stopEncoder);
    stopEncoder();
    try { await finished; }
    finally { clearTimeout(killDeadline); }
    try { await runtime?.close(); }
    finally { await rm(temporary, { force: true }); }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const qualityIndex = args.indexOf('--quality');
  const quality = qualityIndex >= 0 ? args[qualityIndex + 1] : 'standard';
  if (qualityIndex >= 0) args.splice(qualityIndex, 2);
  const [inputPath, mode = 'all', sceneId, output] = args;
  if (!inputPath) throw new Error('Usage: node scripts/export-story-video.mjs project.json [current|all] [scene-id] [output.mp4] [--quality standard|high]');
  const data = JSON.parse(await readFile(resolve(inputPath), 'utf8'));
  const result = await exportStoryVideo({ project: data.project ?? data, sceneId: mode === 'current' ? sceneId : undefined, output, quality });
  console.log(JSON.stringify(result, null, 2));
}
