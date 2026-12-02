# StoryStudio design system

StoryStudio is an editing workspace for layered illustrations. Keep the canvas visually quiet and put the controls for the current task within reach. The artwork provides the strongest color and contrast on the page.

## Surfaces and states

| Role | Color | Usage |
| --- | --- | --- |
| Canvas | `#000000` | Composition and preview surround |
| Chrome | `#121713` | Project bar and workspace navigation |
| Controls | `#0c110d` | Catalogue and inspector surfaces |
| Raised | `#192018` | Inputs, groups, and open menus |
| Selected | `#2a3529` | Current option or open compact panel |
| Text | `#eee9dc` | Names, values, and headings |
| Supporting text | `#a9b4a2` | Units, hints, and status |
| Accent | `#d6b17e` | Primary actions, selection edges, focus |
| Error | `#ffad9a` | Persistent errors and destructive actions |

The shared tokens live in [shell.css](src/studio/shell.css). Use Inter for task labels and instructions, Source Serif 4 for group titles and the wordmark, and JetBrains Mono for timecodes and measured values. Aim for 13px working labels and 12px supporting text. Keep essential control names visible or expose them through accessible labels.

Give an inspector one prominent commit action. “Add” creates a new clip, “Update” edits an existing clip, and “Apply settings” changes scene-wide values without adding a clip. Secondary actions use a quieter treatment. An active state should have an accessible indicator such as `aria-current`, `aria-expanded`, or `aria-pressed` when appropriate. Keep an amber ring for keyboard focus.

## Workspace layout

- **Desktop above 1100px.** Keep the catalogue, fitted preview, and inspector visible for editing. Story can use the inspector space for preview. Timeline and Export put their guidance near the requested task and use the former catalogue space.
- **Tablet from 821 to 1100px.** Keep the preview alongside one control panel. Users can switch or dismiss that panel near the transport.
- **Phone at 820px and below.** Keep the project actions in the header, the workspace strip independently scrollable, and the fitted 16:9 preview above one open panel. Stack Timeline fields below the clip lane. Keep larger targets for transport and frequently tapped controls on coarse pointers.

Reuse the same controls at every width. Panel toggles preserve the scene, selection, and inputs. Avoid using CSS viewport dimensions as scene coordinates. A fitted preview may change size while the authored composition remains the same size.

## Interaction patterns

- Workspace buttons show the current workspace and move focus with Left, Right, Home, and End. Activate a focused workspace with Enter or Space.
- Keyboard selection of a camera move or effect focuses its inspector. Compact panels also move focus to the visible controls. Escape closes the focused compact panel and returns focus to its toggle.
- The transport uses timecode throughout. Precise effect timings use seconds and the seek control announces position and duration. The visible and announced Play/Pause states follow the same playback state.
- Project and row menus dismiss on outside interaction or Escape. Escape returns focus to the initiating control when one is available. Keep editing actions available through a visible row menu on touch.
- Layer filtering includes matches inside collapsed folders and restores the saved folder state when cleared. A canvas drag retains its last visible position if the pointer is interrupted.
- The blank preview offers artwork import and the built-in example. The save status distinguishes an unsaved project, pending changes, and a completed browser save. Download project copy saves a separate portable JSON file. The Export workspace handles MP4 delivery.
- Inline issues explain which field or job needs attention. Time conflicts identify the effect and can lead to the affected Timeline clip. Export holds submitted settings steady during the job and shows what was submitted. Brief notices sit clear of the transport.

## Verification

Run `node scripts/check-ui-polish-browser.mjs` with Chromium installed. It checks workspace reachability at 320, 390, 768, and 900 CSS pixels, navigation by keyboard and touch, project backup and import, scene timing validation, and export recovery. The script writes representative captures under `output/ui-polish/`, including blank Story, Arrange, Timeline, tablet Atmosphere, phone Arrange, and export failure. Use the same demo and frame for visual comparisons.

Use the existing playback, Arrange, Timeline, and MP4 tests to verify project timing, fitted previews, and deterministic preview/export behavior after layout or performance changes. Run the [original review](docs/ui-design-review.md) scenarios again when changing the workspace structure.
