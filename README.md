# StoryStudio

StoryStudio turns layered illustrations into cinematic clips. Arrange artwork on depth planes, animate a 2.5D camera, add environmental effects, and export a single scene or an ordered story as an MP4. The editor previews and exports through the same PixiJS renderer.

![StoryStudio Arrange workspace showing the layered Vinny illustration and layer transform controls](docs/storystudio-example.webp)

## Run locally

Use Node.js 22.18 or newer, npm, and a WebGL-capable browser. For MP4 export, install FFmpeg with H.264 encoding support and FFprobe, then install Playwright Chromium.

~~~sh
npm ci
npx playwright install chromium
npm run dev
~~~

Open the local URL printed in the terminal. The launcher starts the editor and its export worker together. Choose **Open Vinny example** to try the included four-layer illustration.

## Make a clip

1. Import PNG, JPEG, or WebP artwork in **Arrange**. Position and scale layers, organize them in folders, and set their depth in **Parallax**.
2. Add a push-in, truck, orbit, or another move in **Camera Movements**. For independent motion, add a layer effect in **Parallax**.
3. Add lighting or weather in **Atmosphere**. Draw a region in the preview and apply it to a supported effect such as dust, snow, or drifting leaves.
4. Play or scrub the preview and adjust clip timing in **Timeline**. Use **Story** to arrange scenes in playback order.
5. Save your work. Under the project menu, use **Download project copy** to keep a portable backup with its artwork. Use **Export** for a silent 1080p, 60 fps H.264 video.

The project library uses IndexedDB. Keep using the same browser profile and exact local URL to reopen your library. Download project copies before clearing browser data, moving to another machine, or pausing work for an extended period.

## Build and verify

~~~sh
npm test
npm run build
npm run test:production
npm run test:ui-polish
npm run test:project-recovery
npm run test:export-e2e
~~~

The production smoke test compares the built renderer with the development renderer at two reference frames. The export integration test drives the real UI, decodes and probes generated videos, and compares them with preview frames. See the [baseline guide](docs/baseline-release.md) for the release checks and development handoff.

## Repository guide

| Area | Responsibility |
| --- | --- |
| `src/studio/` | Project storage, authoring workspaces, and timeline controls |
| `src/camera/` | Camera, layer, and atmosphere evaluation from absolute scene time |
| `src/engine/` | PixiJS projection and rendering shared by preview and export |
| `scripts/` | Local launcher, export worker, and browser verification |

- [Camera and layer animation](docs/animation.md)
- [Local MP4 export](docs/mp4-export.md)
- [Baseline release and development handoff](docs/baseline-release.md)
