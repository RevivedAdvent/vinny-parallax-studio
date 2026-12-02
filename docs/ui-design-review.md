# StoryStudio UI design review

19 November 2026 · Impeccable 4.10.0 · Operate mode

This review records the editor before the baseline release changes. For current setup and verification, see the [baseline guide](baseline-release.md).

StoryStudio has a clear visual identity. The dark editing surface, restrained amber accents, and large preview put the illustration first. The desktop workspace structure works well, and the Camera Movements, Parallax, and Atmosphere editors already share useful patterns. The biggest consistency problems are in the interaction details. On a phone-width viewport, project controls and workspaces can become unreachable. Across screen sizes, controls change names, emphasis, or behavior as the user moves between related tasks.

**Recommended order.** Make navigation and editing reachable at narrow widths, repair playback and focus feedback, then standardize the controls and status messages. Keep the desktop composition and current project format as the starting point.

## Review scope and evidence

- Reviewed the current working tree, including the Atmosphere Region Selector. Used the Impeccable context, Operate guidance, and audit rubric. StoryStudio has no product brief or design-system document, so the running app and its source supplied the design baseline.
- Inspected all seven workspaces in Chromium at 1440 × 900 with the built-in Vinny example. Also inspected the first-launch blank scene, selected a layer and a camera preset, added a camera move, drew an Atmosphere region, inspected the populated Timeline, and induced an Export connection failure in an isolated browser session.
- Checked Arrange, Atmosphere, and Timeline at 900 × 750. Checked the blank shell, Arrange, Camera Movements, Atmosphere, Timeline, and Export at 390 × 844 in Chromium touch emulation. After the phone-width Project menu tap failed, seeded the example programmatically to inspect downstream layouts. The narrow Timeline capture used the example without added clips.
- Ran Impeccable's source detector on `index.html` and `src/`, and its screenshot and rendered detector against first launch at 1440 × 900 and 390 × 844. Browser findings below identify the state measured. Full screen-reader operation, physical-device gestures, high-effect playback benchmarks, and real MP4 encoding were outside this review.

## Audit score

| Dimension | Score | Evidence |
| --- | --- | --- |
| Accessibility | 2/4 | Many inputs and controls already have names. The Play button keeps that name during playback, the Project popover has inconsistent dismissal, and several controls are very small. |
| Performance | 2/4 | Preview and tools operated in the sampled scene. The production entry bundle was 526 KB minified, and the playback loop updates several DOM fields on each paint. Cost under load needs profiling. |
| Theming | 2/4 | Black, muted green, and amber recur across workspaces. Multiple root overrides and local color values leave surface and control states inconsistent. |
| Responsive design | 1/4 | The 900px samples kept the desktop structure. The 390px samples overflowed and several top-level actions couldn’t be tapped. |
| Implementation integrity | 3/4 | The preview, timeline, and editing tools are specific to illustrated storytelling. Shell interactions and repeated control patterns are the main gaps. |
| **Total** | **10/20** | **Acceptable** on the Impeccable audit rubric. The score describes the inspected implementation and does not establish WCAG conformance. |

The source detector reported two accent-border warnings, on [camera cards](../src/studio/animate.css#L19) and [applied effect rows](../src/studio/parallax.css#L13). The rendered desktop pass reported 12 warnings. The phone pass reported 13 warnings and one line-wrap advisory. Both flagged small functional text, the default blue wordmark, and Inter. The phone pass also caught the scene label covered by a header button. Keep Inter for dense interface text. The serif headings, monospaced timecodes, and artwork give the app its character. Treat the accent-border results as prompts to check selected and applied states together.

### What to preserve

- Keep the preview centered and proportionate as users move through the desktop workspaces. Verify the authored camera framing in browser playback and export whenever changing how the editor fits it on screen.
- Keep named workspace tabs, visible scene and layer context, and exact values alongside visual controls. The Atmosphere Region Selector's rectangle and numeric controls already give users two complementary ways to work.
- Keep the scoped Export action, its in-panel status, and the repeat-download link. The current Timeline already groups visual timing with an exact start and end form.

## Prioritized changes

P1 addresses a major task or accessibility barrier. P2 addresses a problem with a workaround or a repeated inconsistency. P3 records a maintenance improvement. Effort is relative. **S** is a local change, **M** crosses shared components or state, and **L** changes workspace layout or a workflow.

### 1. Make the app bar and workspace navigation fit the screen · P1 · M

**Evidence.** At 390px, the project title, scene name, and save status overlap the action buttons. Save now and Project are clipped. The Project tap failed, and Atmosphere, Timeline, and Export couldn't be reached by tapping their workspace controls in the test. The nav measured 390px wide with roughly 734–780px of content, and the overflow spilled into the document. [Shell layout](../src/style.css#L11) · [Workspace markup](../src/main.ts#L66)

**Change.** Give project and scene context a line that can truncate independently of actions. Keep the project action trigger visible. Give workspaces either a bounded, horizontally scrollable strip with visible scroll cues and the active item in view, or a compact workspace chooser that always displays the current workspace. Keep the full desktop row.

**Implications and check.** A second row costs some canvas height. A compact chooser adds a tap to switch workspaces. Prefer the strip if all destinations can be reached by touch and keyboard without panning the document. Verify every destination and project action at 320, 390, 768, and 900 CSS px with long names and at 200% zoom.

### 2. Give narrow layouts a canvas-and-controls workflow · P1 · L

**Evidence.** At 390px the Arrange viewer measured 447px wide and its frame and scrubber spilled past the right edge. Camera and Atmosphere place the catalogue above a tall preview and the inspector below it. This puts the preset, artwork, and effect fields more than a screen apart. The Timeline uses a wide ruler and edit row below another tall preview. At 900px the Atmosphere preview fits, but long labels wrap and the three-column shell leaves a 73px scrubber. [Shell breakpoints](../src/style.css#L43) · [Camera and Timeline breakpoints](../src/studio/animate.css#L45) · [Atmosphere breakpoint](../src/studio/atmosphere.css#L27)

**Change.** Introduce a tablet layout with one expanded side panel and a phone layout that puts a fitted 16:9 preview and compact transport near the editor. Use a single, dismissible controls panel with clear Layers, Effects, or Inspector sections for the active workspace. Contain horizontal scroll inside Timeline lanes and stack their timing controls underneath at narrow widths. Let users deliberately expand the preview or panels.

**Implications and check.** A dedicated small-screen layout changes focus order and where people find controls. Preserve selection, current time, drafts, and pointer coordinates through panel switches and orientation changes. Confirm that Arrange transforms, the Region Selector, and Timeline retiming work in the smaller preview without changing scene coordinates or exported framing.

### 3. Repair playback names and keyboard navigation · P1 · M

**Evidence.** Space on the focused Play button changed the visible glyph to pause, but its accessible name remained “Play.” Scrubbing changes the announced unit between frames and seconds across workspaces. The workspace buttons are individually tabbable and use `aria-current`. Arrow Right on the focused Export button did not move focus. Numeric controls, the timeline seek buttons, and the preview already expose useful names. [Workspace and transport markup](../src/main.ts#L66) · [Playback handlers](../src/main.ts#L151)

**Change.** Set Play or Pause from a single playback state update used by buttons, scrubbing, scene changes, and end of playback. Give the seek control a readable current time and duration while retaining its numeric model. Choose one workspace-navigation pattern. If it becomes a tab set, implement selected state, panel associations, and arrow-key focus movement together. Label the navigation and inspector landmarks by purpose and keep focus visible against each surface. [WAI-ARIA Tabs Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)

**Implications and check.** Shortcut scopes must distinguish workspace navigation, frame stepping, text editing, and canvas nudging. Walk the full UI from the keyboard and with a screen reader. Check names and focus after playback start, pause, seek, end, and workspace changes.

### 4. Increase editing hit areas and surface row actions · P1 · M

**Evidence.** The measured numeric steppers are 12 × 9px and stacked with adjacent actions. Arrange's visibility toggle measured 18 × 20px and its lock button 20 × 24px. Layer action glyphs are visually hidden on many unselected rows, and folder actions depend on hover styling. Arrange also uses canvas gestures, with exact-value controls available in its inspector. [Layer and folder controls](../src/style.css#L105) · [Number stepper sizing](../src/style.css#L197) · [Arrange viewport](../src/studio/arrange-viewport.ts#L78)

**Change.** Make frequent actions at least 24 × 24 CSS px or verify the applicable target-spacing or equivalent-control exception. Use about 44px for the main touch controls where layout allows. Offer one visible, labelled action trigger per row and place secondary actions in it. On narrow layouts use adjacent increment and decrement buttons with larger hit areas, or leave the full-width numeric field with its native editing affordances. Keep non-drag alternatives for sorting and selecting artwork. [WCAG 2.2 target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)

**Implications and check.** Taller controls reduce the number of visible layers, and larger handles can overlap at small canvas zoom levels. Prioritize full layer names and common actions over fitting every glyph on a row. Verify target spacing, tab order, long-press or menu access, interrupted drags, and region handles on a physical touch device.

### 5. Use one visual vocabulary for surfaces, text, and actions · P2 · M

**Evidence.** The wordmark renders as a default blue underlined link on black, measured at about 2.2:1 by the detector. Branding has a contrast exception, but the default link treatment visually competes with the amber controls. Functional text includes a 9.6px project label and numerous near-10px labels. Panel backgrounds are repeatedly set and overridden, and the camera, parallax, and export commit actions use different visual emphasis. [Typeface and shell styles](../src/style.css#L8) · [Palette override](../src/style.css#L224) · [Parallax actions](../src/studio/parallax.ts#L347)

**Change.** Style the wordmark deliberately and give it a meaningful destination if it remains a link. Formalize tokens for canvas, chrome, raised groups, borders, text, muted text, selection, focus, and error. Keep Inter for controls, Source Serif 4 for titles, and JetBrains Mono for values. Start with roughly 13–14px for working labels, 12px for supporting text, and a restrained typography scale. Use one prominent commit button per inspector, a quieter secondary tier, and a distinct destructive state. Make active selections legible through a label, marker, or state in addition to color. [WCAG 2.2 text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)

**Implications and check.** Larger text increases wrapping and inspector scroll. Adjust panel layout before raising every font size at once. Compare normal, hover, focus, selected, disabled, and error states on actual backgrounds. Confirm measured contrast for functional text and state indicators.

### 6. Align the Camera, Parallax, and Atmosphere editor patterns · P2 · M

**Evidence.** Camera starts with a separate coordinate tool and collapsed move groups. Parallax and Atmosphere use a catalogue intro and an initially open group. Commit labels include “Add movement,” “Apply settings,” and “Add effect.” Region selection has both “Finish Region Selection” and “Done.” Each label makes sense locally, but their combined hierarchy makes it harder to tell what starts a tool, creates a clip, or updates an existing setting. [Workspace markup](../src/main.ts#L68) · [Camera tools](../src/studio/animate.ts) · [Atmosphere inspector](../src/studio/atmosphere.ts#L484)

**Change.** Use the same panel order and states for the applied list, catalogue, selected item, basic fields, timing, and advanced controls. Keep coordinate and region tools next to the settings that use them, with a clear route to exit back to the effect. Use “Add” for a new clip and “Update” for an existing clip. Keep “Apply settings” for a scene-wide operation such as depth when it does not create a clip. Show target layer, region eligibility, and pending edits where decisions happen.

**Implications and check.** Shared components should preserve the distinct depth, clip, and region behaviors. Test adding a second instance, editing an existing clip, resetting scene-wide depth, leaving an unfinished form, and moving between timeline and inspector without silently committing drafts.

### 7. Improve first launch and simplify sparse workspaces · P2 · S–M

**Evidence.** First-launch Story sends users to Arrange through helper text in several places. Arrange adds an import action in the sidebar, while its central prompt is text-only. The Story inspector is mostly empty in the sampled view. Timeline and Export reserve the desktop sidebar for a heading and one short paragraph. The example is under Project. [Shell and empty preview markup](../src/main.ts#L66)

**Change.** Give the blank preview one contextual primary action. In Story use “Import artwork” to lead into Arrange and expose “Open example” as a secondary choice. In Arrange connect the blank-preview action directly to its existing importer and keep the sidebar Import action for populated projects. Put Timeline empty guidance near the empty lanes and Export prerequisites near the Export action. Reclaim empty columns while maintaining a predictable canvas and transport position.

**Implications and check.** A better empty path teaches the workflow with fewer exits. Removing unused columns can cause canvas jumps, so compare blank and filled states across workspaces. Verify the active project stays intact when opening the example and that keyboard users can complete the first import.

### 8. Make menus, confirmations, and notices behave consistently · P2 · M

**Evidence.** After selecting the example, the Project menu stayed open on a workspace switch and after Escape. It covered the inspector in the first capture. The layer context menu already has outside-click and Escape dismissal. The region-selected and save toasts visibly cover part of the transport at 1440px. Project and scene actions use native prompts and confirms alongside custom inspector controls. [Project handlers](../src/main.ts#L146) · [Context menu](../src/studio/menu.ts#L39) · [Toast](../src/main.ts#L38)

**Change.** Dismiss Project on action, outside interaction, and Escape. Return focus to the trigger on keyboard dismissal and keep menus inside the viewport. Give duplicate, rename, and delete consistent labels and confirmation behavior. Place brief notices clear of the transport. Reserve persistent in-context feedback for failures. Use an accessible dialog for destructive actions if replacing the native confirm.

**Implications and check.** Custom dialogs add focus management and regression risk. Fix dismissal and notice placement before replacing native dialogs. Verify Escape, outside click, returning focus, destructive cancellation, and keeping the scrubber usable while a notice is visible.

### 9. Carry time and scene context across workspaces · P2 · M

**Evidence.** The same transport switches from timecode and frame count in Story and Arrange to decimal seconds in the effect workspaces. The Timeline repeats its time and duration in the transport and header. It also combines a short visual clip with Start/End fields and a separate Apply timing action. [Playback labels](../src/main.ts#L73) · [Timeline renderer](../src/studio/timeline.ts#L10)

**Change.** Pick a stable main time readout for the whole editor and keep frame precision available beside it or on demand. Retain seconds in effect timing fields and state the unit once per group. Show the active scene in Timeline and identify its tracks and Edit actions by effect name. Keep the current playhead when opening an effect from Timeline.

**Implications and check.** Frame-to-second formatting can change how a user interprets the last playable frame. Keep authored durations, frame rounding, and the end-of-scene convention intact. Test 24fps and 60fps scenes, short clips, end-of-scene seeking, and the Timeline-to-editor round trip.

### 10. Make saved state, validation, and recovery explicit · P2 · M–L

**Evidence.** The header uses “Saved locally,” “Unsaved changes,” and “Saving…,” while Save now can also produce a toast. Some invalid scene edits use a short toast and reset the input. Shortening a scene past an effect endpoint produces generic guidance. Projects live in browser storage and Open accepts project JSON. The source contains a portable-copy helper, but the current project menu has no download-project action. [Save and autosave](../src/main.ts#L43) · [Portable copy and project import](../src/main.ts#L128) · [Scene validation](../src/main.ts#L146)

**Change.** Give save status a persistent place and announce state transitions without repeating every successful autosave. Show field validation beside Duration and Frame rate. When an endpoint blocks a duration change, identify the effect and link to its Timeline row. Clarify “Open project file” versus switching among local projects. Add a separate “Download project copy” action using the existing portable format if file backup is in scope.

**Implications and check.** Backup is a small product feature in addition to a copy change. Asset packaging can increase memory use and download size. Check error recovery, IndexedDB failure, export independence, and portable round trips with imported artwork before offering backups as reliable.

### 11. Keep Export choices and job status coherent · P2 · M

**Evidence.** The scoped action and repeat-download link are good foundations. With the endpoint deliberately unavailable, the panel reported the failure inline and gave a startup command. While a job runs, the implementation disables Export but leaves scope and quality controls adjustable. The finished status describes the submitted job, which can then differ from the currently selected controls. [Export flow](../src/main.ts#L78) · [MP4 workflow](mp4-export.md)

**Change.** Keep a compact job summary showing the submitted scene or story, quality, and duration. Lock inputs during a job or label changes as settings for the next export. Put retry guidance beside a persistent error and preserve the chosen settings. Keep the developer startup command in expandable troubleshooting. Show init, render, verify, and ready using clear status rather than fake percentages.

**Implications and check.** Locking inputs makes the displayed job unambiguous but prevents preparing the next export. An explicit next-job draft allows that at the cost of more state. Test offline recovery, repeated exports, both scopes, and the result download with the local service and actual MP4 files.

### 12. Profile the editor before optimizing it · P2 · M

**Evidence.** The existing production build emitted a 526 KB minified main JS file and an 82 KB CSS file. The live playback loop updates the seek control, clock, and several inspector fields on successive frames. This review did not measure a dropped-frame rate or link the bundle size to an observed delay. [Playback updates](../src/main.ts#L72) · [Frame loop](../src/main.ts#L154)

**Change.** Measure time to interactive, workspace switch latency, and frame pacing for a blank scene, the example, and a larger multilayer scene with atmosphere. If profiling shows contention, update inspector fields only when their values change, reduce nonessential UI update frequency during playback, and evaluate deferring infrequently used editor code.

**Implications and check.** Lazy loading can move a cost from startup into a tool switch. Throttling presentation must keep the playhead and export renderer tied to the same authored time. Compare production traces and run deterministic seek and preview-to-export parity checks before and after.

### 13. Record the system and keep visual regression fixtures · P3 · M

**Evidence.** The visual language currently lives in the CSS and repeated form markup. Existing browser tests already exercise canvas fit, timing, and export behavior. [Studio browser checks](../scripts/check-studio-browser.mjs) · [Timeline browser checks](../scripts/check-timeline-browser.mjs)

**Change.** Document the agreed palette, type ramp, control hierarchy, breakpoints, menu behavior, and empty-state patterns in `DESIGN.md` after the first pass. Add a small visual fixture set for blank first launch, selected artwork, a region-enabled effect, a populated Timeline, and export failure. Include keyboard walkthrough and narrow-width smoke checks.

**Implications and check.** Keep fixtures few and use a fixed demo scene and frame. This reduces snapshot churn while catching changes that functional assertions miss. Update documentation and visual baselines only when a design change is intentional.

## Implementation sequence

| Pass | Impeccable workflow | Exit condition |
| --- | --- | --- |
| 1. Reachability | `$impeccable adapt` and `$impeccable harden` for the shell, focus, and hit areas | All workspaces and project actions are reachable at narrow widths. Playback and menus announce and restore the expected state. |
| 2. Consistency | `$impeccable extract`, `$impeccable layout`, and `$impeccable typeset` for shared controls and inspector patterns | One visual vocabulary across primary actions, selection, fields, notices, and time readouts. |
| 3. Workflow clarity | `$impeccable onboard`, `$impeccable clarify`, and `$impeccable optimize` for first launch, persistence, export, and measured hot paths | A user can import, edit, retime, save, and recover from a failed export with clear feedback. |
| 4. Closeout | `$impeccable document` and `$impeccable polish` | Desktop and narrow fixtures agree with the documented system. Repeat the audit and verify project round trips and render parity. |
