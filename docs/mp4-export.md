# Local MP4 export

Install Playwright Chromium, FFmpeg with `libx264` or `libopenh264`, and FFprobe. Keep FFmpeg and FFprobe on your `PATH`, or set `FFMPEG_PATH` and `FFPROBE_PATH` to the executables.

~~~sh
npx playwright install chromium
npm run dev
~~~

The launcher starts both the editor and the local export worker. Set `VITE_PORT` or `EXPORT_PORT` when their default ports (5173 and 4179) are already occupied. Changing the editor port gives the browser a separate local project library.

Run `node scripts/export-server.mjs --check` to verify Chromium, FFmpeg, the H.264 encoder, and FFprobe.

In **Export**, choose **Current scene** for the open scene or **All scenes** for a video joined in Story order. Both quality presets output silent H.264 MP4 at 1920 × 1080 and 60 fps. Scenes retain their own authoring frame rates, and the exporter samples each scene's timeline at 60 fps.

The worker accepts up to 10 minutes per export, 80 MiB per submitted project, and 40 MiB per decoded image. Export longer stories one scene at a time. Resize large source images before importing them to reduce the project size.

Use **Cancel export** to stop an active render. When it finishes, save the downloaded video to keep it. **Download again** is available while the worker still has the temporary result.

## Artwork and rendering

The worker opens the same PixiJS scene renderer used by the preview and evaluates camera, layer, and atmosphere effects from the absolute scene time. Artwork from non-16:9 scenes is fitted inside the output frame with black bars. Export joins scenes with hard cuts.

Use imported PNG, JPEG, or WebP artwork. The worker reads embedded images and project assets under `public/assets/`. If an old project references a temporary browser file or a remote URL, reimport the original image before exporting. Missing or unreadable artwork is reported with its scene and layer.

## Tests

~~~sh
npm run test:export-service
npm run test:export
npm run test:export-quality
npm run test:export-ui -- --cancel-only
npm run test:export-e2e
~~~

The MP4 integration check exercises both scopes through the editor, decodes every frame, compares selected frames to the preview, and verifies failure handling. It writes videos, preview captures, and FFprobe metadata to `output/export-e2e/`. See the [baseline guide](baseline-release.md) for the animation and browser checks.
