# StoryStudio baseline release

This baseline covers the local workflow from layered illustration through camera and effects editing, scene timing, preview, and H.264 export. Older saved stories retain their camera and layer animation tracks. New clips use the current camera and effect tools.

## Verify the baseline

Start with the dependency setup in the [README](../README.md). On Linux, Playwright can install Chromium's system dependencies with `npx playwright install --with-deps chromium`.

| Check | Command | What it verifies |
| --- | --- | --- |
| Type checking and production bundle | `npm run build` | TypeScript compilation and bundled editor |
| Automated unit tests | `npm test` | Camera evaluation, region geometry, project validation, layers, and export service |
| Production browser | `npm run test:production` | Built editor and built-in example load locally. Two reference PNG frames match development output byte for byte |
| Editor and recovery | `npm run test:browser`, `npm run test:ui-polish`, and `npm run test:project-recovery` | Keyboard controls, layout, project backup and import, and recovery when project artwork fails to load |
| Authoring workspaces | `npm run test:arrange-browser`, `npm run test:camera-moves-browser`, `npm run test:spatial-moves-browser`, `npm run test:parallax-browser`, `npm run test:timeline-browser`, and `npm run test:atmosphere-browser` | Camera and layer authoring, clip timing, region placement, and render behavior |
| Export controls | `npm run test:export-ui -- --cancel-only` | Cancelling while a job is being submitted or rendered, followed by keyboard focus and control recovery |
| MP4 integration | `npm run test:export-e2e` | Current scene and all scenes, preview parity, frame counts, H.264 metadata, and a missing-asset error |
| Animated project export | `npm run test:animation-export` and `npm run test:animation-export-ui` | Legacy 24 fps tracks rendered at 60 fps, precise scene cut, animated downloads, and rotated Atmosphere region parity |

GitHub Actions runs the build, unit tests, production browser checks, editor workflows, and MP4 integration on Linux with Node 22 and Playwright Chromium. The animated legacy-project proofs are longer local checks and use the same checked-in fixture generator. The scripts write captures and reports into ignored subdirectories under `output/`. Use Chromium for a repeatable browser check when verifying a fresh checkout.

The production comparison can also check a recorded PNG master by setting `STUDIO_MASTER_MANIFEST` to its manifest path. To generate a new master for the reference camera scene, use a fresh output directory.

~~~sh
npm run render:frames -- --config scripts/fixtures/camera-core.json --dir output/reference-master
STUDIO_MASTER_MANIFEST=output/reference-master/manifest.json npm run test:production
~~~

## Mark and resume the release

1. Wait for the baseline checks on the pull request and review the checks on the merged commit.
2. Smoke-test the built-in Vinny example. Save a project with at least one movement, download a portable copy, reopen it, and export a short sequence.
3. Tag the merged commit as `v1.0.0`. Keep the tag fixed as the reference point for future work.
4. Back up authored `.story.json` files and finished MP4s before pausing. The browser-local library is tied to its profile and origin, so record the local URL if you plan to reopen it later.

To resume, check out the baseline tag in a fresh checkout, run `npm ci` and `npm run dev`, and confirm you can open both the built-in example and a portable project. Run the checks above before changing the renderer, saved project format, or export worker. The optional source-art registration tool uses Python and Pillow. Run `uv run --with pillow python scripts/normalize-layers.py` only when regenerating the built-in example assets.

## Future milestones

- **Editing and recovery.** Add undo and redo for compound edits, then add a durable recovery journal if reopening edits before autosave becomes a requirement. Keep portable backup and restore covered as the saved format grows.
- **Longer exports.** Measure memory and render time on representative multi-scene stories, including high-resolution source art and effect-heavy scenes. Use the measurements to prioritize frame capture, worker status and performance.
- **Video editing.** Add audio and scene transitions if the app grows beyond silent illustrated clips. These features introduce a story-level timebase and require new preview and export parity checks.
- **Broader device coverage.** Add browser and GPU coverage once the intended platforms are established. The baseline automation covers Chromium with software rendering in CI.
