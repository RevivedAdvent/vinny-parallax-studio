import './style.css';
import './studio/animate.css';
import { createCameraScene, loadArtwork, type CameraScene } from './engine/camera-scene.ts';
import { createProject, createScene, exampleProject, validateProject, type StoryProject } from './studio/project.ts';
import { deleteProject, readProject, readProjects, writeProject } from './studio/project-storage.ts';
import type { CameraSceneConfig } from './camera/types.ts';
import { validateScene } from './camera/validate.ts';
import { createAnimateWorkspace } from './studio/animate.ts';
import { createParallaxWorkspace } from './studio/parallax.ts';
import { createAtmosphereWorkspace } from './studio/atmosphere.ts';
import { createAtmosphereRegionSelector } from './studio/atmosphere-region-selector.ts';
import './studio/atmosphere.css';
import './studio/parallax.css';
import { createLayersPanel } from './studio/layers-panel.ts';
import { createLayerCommands } from './studio/layer-commands.ts';
import { createLayerInspector } from './studio/layer-inspector.ts';
import { createArrangeViewport } from './studio/arrange-viewport.ts';
import { sceneDuration } from './camera/animation.ts';
import { moveNames } from './camera/moves.ts';
import { layerEffectNames } from './camera/layer-effects.ts';
import { atmosphereNames } from './camera/atmosphere.ts';
import { icons } from './studio/icons.ts';
import { bindStudioShell } from './studio/shell.ts';
import './studio/shell.css';
import './studio/session.css';
import { MAX_EXPORT_DURATION_SECONDS, MAX_EXPORT_FRAMES, MAX_EXPORT_PAYLOAD_BYTES, exportFrameCount } from './export-spec.ts';

declare global { interface Window { __CAMERA_INPUT__?: { config: CameraSceneConfig; intensity?: number }; cameraStudio: { ready:boolean; renderFrame:(n:number)=>void; renderTime?:(seconds:number)=>void; capture:(png?:boolean)=>unknown; getState?:()=>unknown; setIntensity?:(n:number)=>void; setConfig?:(config:CameraSceneConfig)=>Promise<void>; regionSelector?:{activate:()=>void;deactivate:()=>void;refresh:()=>void;clear:()=>void;isActive:()=>boolean;region:()=>unknown;setRegion:(region:{x:number;y:number;width:number;height:number;rotation:number}|null)=>void;debug?:()=>unknown} } } }
const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const root=document.querySelector<HTMLDivElement>('#app')!;
let project:StoryProject=createProject('My New Story'), scene!:CameraScene, sceneId='',frame=0,playing=false,toastTimer=0,workspace:Workspace='story';
let playbackStarted=0,playbackStartFrame=0;
let shell: ReturnType<typeof bindStudioShell>;
const workspaces = [
  ['story', 'Story'], ['arrange', 'Arrange'], ['animate', 'Camera Movements'],
  ['parallax', 'Parallax'], ['atmosphere', 'Atmosphere'], ['effects', 'Timeline'], ['export', 'Export'],
] as const;
type Workspace = (typeof workspaces)[number][0];
let layersPanel:ReturnType<typeof createLayersPanel>|undefined;
let layerCommands:ReturnType<typeof createLayerCommands>|undefined;
let inspector:ReturnType<typeof createLayerInspector>|undefined;
let arrangeViewport:ReturnType<typeof createArrangeViewport>|undefined;
const uid=()=>crypto.randomUUID();
const parallax=createParallaxWorkspace({getScene:()=>active(),getSceneKey:()=>`${project.id}/${active().id}`,getTime:()=>frame/active().fps,seek:seekTo,getArrangeSelection:selectionIds,notify:toast,commit:commitScene});
const regionSelector=createAtmosphereRegionSelector({getScene:()=>active(),getSceneKey:()=>`${project.id}/${active().id}`,notify:toast,onChange:()=>atmosphere.syncRegion()});
const atmosphere=createAtmosphereWorkspace({getScene:()=>active(),getSceneKey:()=>`${project.id}/${active().id}`,getTime:()=>frame/active().fps,seek:seekTo,notify:toast,regionSelector,commit:commitScene});
const animate=createAnimateWorkspace({getScene:()=>active(),getSceneKey:()=>`${project.id}/${active().id}`,getTime:()=>frame/active().fps,getCameraView:()=>scene.getCameraView(),seek:seekTo,openCamera:()=>activateWorkspace('animate', true),openParallax:openParallaxEffect,openAtmosphere:openAtmosphereEffect,notify:toast,commit:commitScene});
function openParallaxEffect(effectId:string) {
  activateWorkspace('parallax', true);
  parallax.open(effectId);
}
function openAtmosphereEffect(effectId:string) {
  activateWorkspace('atmosphere', true);
  atmosphere.open(effectId);
  regionSelector.refresh();
}
function usesSecondScrub() {
  return workspace==='animate'||workspace==='effects'||workspace==='parallax'||workspace==='atmosphere';
}
function setPlaying(next:boolean) {
  playing=next;
  const play=$('play');
  const label=next?'Pause':'Play';
  play.setAttribute('aria-label',label);
  play.title=label;
  play.innerHTML=next?icons.pause:icons.play;
}
function seekTo(seconds:number) {
  setPlaying(false);
  frame=seconds*active().fps;
  paint(false);
}
function activateWorkspace(next: Workspace, showInspector=false) {
  setPlaying(false);
  if (workspace!==next) shell.setPanel(next==='export'?'inspector':'controls');
  workspace=next;
  if (workspace!=='animate') animate.stopPicker();
  if (workspace!=='atmosphere') regionSelector.deactivate();
  if (showInspector) shell.setPanel('inspector');
  frame=Math.min(frame,playbackEnd());
  renderLists();
  paint(false);
  regionSelector.refresh();
  if (showInspector) $('context-inspector').focus({preventScroll: true});
}
function active(){return project.scenes.find(s=>s.id===sceneId)??project.scenes[0]!;}
function toast(message:string){const el=$('toast');if(!el)return;el.textContent=message;el.classList.add('visible');clearTimeout(toastTimer);toastTimer=window.setTimeout(()=>el.classList.remove('visible'),4000);}
function playbackEnd(){return active().totalFrames-(usesSecondScrub()?0:1);}
function timecode(f:number,fps=active().fps){return `${Math.floor(f/fps/60).toString().padStart(2,'0')}:${Math.floor(f/fps%60).toString().padStart(2,'0')}:${(f%fps).toString().padStart(2,'0')}`;}
let autosaveTimer=0;
let revision=0;
let savedRevision=0;
let saveInFlight:Promise<void>|undefined;
let editing:Promise<void>=Promise.resolve();
let transitioning=false;
const savedProjects=new Map<string, Pick<StoryProject,'id'|'title'|'updatedAt'>>();

function saveStatus(message:string, failed=false) {
  const status=$('save-status');
  if (status.textContent!==message) status.textContent=message;
  status.toggleAttribute('data-error',failed);
}

function confirmUnsavedExit(event:BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue='';
}

function updateUnloadGuard() {
  if (revision!==savedRevision) window.addEventListener('beforeunload',confirmUnsavedExit);
  else window.removeEventListener('beforeunload',confirmUnsavedExit);
}

function rememberProject(saved:StoryProject) {
  const {id,title,updatedAt}=saved;
  savedProjects.set(id,{id,title,updatedAt});
}

async function storeProject(value:StoryProject) {
  const snapshot=validateProject({...value,updatedAt:new Date().toISOString()});
  await writeProject(snapshot);
  rememberProject(snapshot);
}

async function persist(force=false) {
  clearTimeout(autosaveTimer);
  if (saveInFlight) await saveInFlight;
  if (revision===savedRevision && (!force || savedProjects.has(project.id))) return;
  if (!saveInFlight) saveInFlight=flushProject();
  await saveInFlight;
}

async function flushProject() {
  try {
    const savingRevision=revision;
    saveStatus('Saving…');
    try {
      await storeProject(project);
    } catch (error) {
      saveStatus('Save failed',true);
      throw error;
    }
    savedRevision=savingRevision;
    if (revision===savedRevision) saveStatus('Saved locally');
    updateUnloadGuard();
  } finally { saveInFlight=undefined; }
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer=window.setTimeout(()=>{
    if(pointerHeld){scheduleAutosave();return;}
    void persist().catch(()=>toast('Could not save locally. Try Save now or download a project copy.'));
  },180);
}

function restoreListFocus(list:HTMLElement,key:string,id:string|undefined) {
  if (!id) return;
  const button=list.querySelector<HTMLElement>(`[data-${key}="${CSS.escape(id)}"]`);
  (button??list.querySelector<HTMLElement>('[aria-current="true"]'))?.focus({preventScroll:true});
}

function renderProjects() {
  const list=$('project-list');
  const focused=list.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.projectId:undefined;
  const all=[...savedProjects.values()].filter(saved=>saved.id!==project.id);
  all.sort((a,b)=>String(b.updatedAt??'').localeCompare(String(a.updatedAt??'')));
  const fragment=document.createDocumentFragment();
  for (const item of [...all,project]) {
    const button=document.createElement('button');
    button.className='nav-item'+(item.id===project.id?' selected':'');
    button.dataset.projectId=item.id;
    button.setAttribute('aria-current',String(item.id===project.id));
    button.textContent=item.title||'Untitled story';
    button.onclick=()=>{
      if (item.id!==project.id) void withTransition(async()=>{
        const saved=await readProject(item.id);
        if (!saved) throw new Error('This project is no longer available in this browser.');
        await openScene(validateProject(saved));
      }).catch(error=>toast(`Cannot open project. ${error.message}`));
    };
    fragment.append(button);
  }
  list.replaceChildren(fragment);
  restoreListFocus(list,'project-id',focused);
}

function renderScenes() {
  const list=$('scene-list');
  const focused=list.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.sceneId:undefined;
  const fragment=document.createDocumentFragment();
  project.scenes.forEach((item,index)=>{
    const button=document.createElement('button');
    button.className='scene-item'+(item.id===sceneId?' selected':'');
    button.dataset.sceneId=item.id;
    button.setAttribute('aria-current',String(item.id===sceneId));
    button.innerHTML=`<span>${String(index+1).padStart(2,'0')}</span> ${escapeHtml(item.title??'Untitled scene')} <small>${(item.totalFrames/item.fps).toFixed(1)}s</small>`;
    button.onclick=()=>{
      if (sceneId!==item.id) void withTransition(()=>openScene(project,item.id))
        .catch(error=>toast(`Cannot open scene. ${error.message}`));
    };
    fragment.append(button);
  });
  list.replaceChildren(fragment);
  restoreListFocus(list,'scene-id',focused);
}
function renderLists(){
 renderProjects();
 renderLayers();
 $('header-project').textContent=project.title;$('sidebar-project').textContent=project.title;
 const cfg=active();$('header-scene').textContent=cfg.title??'Untitled scene';$('scene-summary').textContent=`${project.scenes.length} scene${project.scenes.length===1?'':'s'} · ${cfg.width}×${cfg.height}`;$('scene-count').textContent=String(project.scenes.length);
 renderScenes();
 updateExportInfo();
 root.dataset.workspace=workspace;
 shell.update(workspace);
 setText('timeline-scene',cfg.title??'Untitled scene');
 $('scene-up').toggleAttribute('disabled',project.scenes[0]?.id===sceneId);
 $('scene-down').toggleAttribute('disabled',project.scenes.at(-1)?.id===sceneId);
 $('delete-scene').toggleAttribute('disabled',project.scenes.length===1);
 const title=$('inspector-title');title.textContent=workspace==='story'?'SCENE DETAILS':workspace==='export'?'MP4 EXPORT':workspace==='animate'?'CAMERA MOVEMENT':workspace==='parallax'?'PARALLAX EFFECT':workspace==='atmosphere'?'ATMOSPHERE EFFECT':workspace==='effects'?'TIMELINE':'LAYER PROPERTIES';
 $('context-inspector').classList.toggle('show-export',workspace==='export');
 if(workspace==='animate'||workspace==='effects'||workspace==='atmosphere')animate.render();
 if(workspace==='parallax')parallax.render();
 if(workspace==='atmosphere')atmosphere.render();

}
function escapeHtml(s:string){return s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));}
function markup(){root.innerHTML=`<header class="appbar">
   <div class="brand"><span class="brand-mark" aria-hidden="true">S</span><span>StoryStudio</span></div>
   <div class="project-heading" aria-label="Current project and scene"><b id="header-project"></b><span aria-hidden="true">·</span><span id="header-scene"></span></div>
   <span id="save-status" class="save-status" role="status" aria-atomic="true">Not saved yet</span>
   <div class="global-actions">
     <button id="new-project" aria-label="New project">${icons.add} New</button>
     <button id="open-project" aria-label="Open project file">Open file</button><input id="project-file" type="file" accept=".story.json,application/json" hidden>
     <button id="save" title="Save this project to this browser">Save now</button>
     <details class="project-menu"><summary>Project ${icons.chevron}</summary><div class="menu-pop">
       <button id="rename-project">Rename project</button><button id="duplicate-project">Duplicate project</button>
       <button id="download-project">Download project copy</button><button id="example">Open Vinny example</button>
       <button id="delete-project" class="danger-action">Delete project</button>
     </div></details>
   </div>
 </header>
 <nav class="workspace-nav" aria-label="Studio workspaces">${workspaces.map(([id,label])=>`<button type="button" data-tab="${id}" class="workspace-tab" aria-controls="studio-workspace">${label}</button>`).join('')}</nav>
 <main class="studio-shell" id="studio-workspace"><aside class="side-nav" id="side-nav" tabindex="-1" aria-label="Workspace controls"><section class="nav-pane story-pane"><div class="panel-heading">PROJECTS</div><p id="project-recovery" role="status" hidden></p><div id="project-list"></div><div class="project-card"><b id="sidebar-project"></b><div class="scene-summary" id="scene-summary"></div></div><div class="panel-heading scene-heading">SCENES <span id="scene-count"></span><button id="add-scene" title="Create a blank scene">${icons.add} Scene</button></div><div id="scene-list"></div><div class="row-actions"><button id="scene-up" title="Move scene earlier">${icons.front} Earlier</button><button id="scene-down" title="Move scene later">${icons.back} Later</button></div><div class="row-actions"><button id="duplicate-scene">Duplicate</button><button id="delete-scene">Delete</button></div><label class="field scene-field">Scene title<input id="scene-title"></label><label class="field scene-field">Duration · seconds<input id="scene-duration" type="number" min="1" max="600" aria-describedby="scene-duration-error"></label><p class="scene-field-error" id="scene-duration-error" role="alert" hidden></p><button type="button" id="scene-timing-link" hidden>Review in Timeline</button><label class="field scene-field">Frame rate · fps<input id="scene-fps" type="number" min="1" max="120" aria-describedby="scene-fps-error"></label><p class="scene-field-error" id="scene-fps-error" role="alert" hidden></p></section><section class="nav-pane arrange-pane"><div class="panel-heading">LAYERS <span class="heading-actions"><button id="add-folder" title="Create a folder to group layers">${icons.add} Folder</button><button id="import" title="Import artwork images">${icons.add} Import</button></span><input id="asset-files" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden></div><div class="layer-meta-row"><span id="layer-meta"></span><label class="layer-search" id="layer-search-wrap"><span class="search-glyph" aria-hidden="true">${icons.search}</span><input id="layer-search" type="search" placeholder="Filter layers" aria-label="Filter layers"></label></div><div class="layer-list" id="layer-list" role="tree" aria-label="Layers"></div><p class="nav-help arrange-help">Drag to restack. Drop a layer on a folder to group it. Use Layer actions to reorder without dragging. Adjust depth in Parallax.</p></section><section class="nav-pane animate-pane"><div class="coordinate-controls"><button type="button" id="coordinate-picker" class="outline" aria-pressed="false">Coordinate picker</button><output id="coordinate-readout" aria-live="polite">Turn on the picker, then select a point in the preview.</output></div><details id="applied-camera" class="applied-effects"><summary class="applied-summary"><span class="applied-glyph" aria-hidden="true"></span><span class="applied-label">APPLIED EFFECTS</span><span class="applied-count" id="animate-count">0</span><span class="applied-clock" id="animate-clock"></span></summary><div id="animation-effects-list"></div></details><details id="camera-basic-moves" class="effect-category"><summary class="effect-category-head"><span class="effect-category-name">Basic cinematic moves</span><span class="effect-category-count" id="camera-basic-count"></span></summary><div id="animation-targets"></div></details><details id="camera-spatial-moves" class="effect-category"><summary class="effect-category-head"><span class="effect-category-name">Spatial and reveal moves</span><span class="effect-category-count" id="camera-spatial-count"></span></summary><div id="spatial-moves-targets"></div></details><details id="camera-advanced-moves" class="effect-category"><summary class="effect-category-head"><span class="effect-category-name">Stylized and advanced moves</span><span class="effect-category-count" id="camera-advanced-count"></span></summary><div id="advanced-moves-targets"></div></details></section><section class="nav-pane parallax-pane"><details id="applied-parallax" class="applied-effects"><summary class="applied-summary"><span class="applied-glyph" aria-hidden="true"></span><span class="applied-label">APPLIED EFFECTS</span><span class="applied-count" id="parallax-count">0</span><span class="applied-clock" id="parallax-clock"></span></summary><div id="parallax-effects-list"></div></details><div class="parallax-catalogue-intro"><div class="panel-heading">EFFECT CATALOGUE</div><p class="nav-help">Choose a technique, then use Basic settings for the main look and Advanced settings for precision.</p></div><div id="parallax-categories"></div></section><section class="nav-pane atmosphere-pane"><details id="applied-atmosphere" class="applied-effects"><summary class="applied-summary"><span class="applied-glyph" aria-hidden="true"></span><span class="applied-label">APPLIED EFFECTS</span><span class="applied-count" id="atmosphere-count">0</span><span class="applied-clock" id="atmosphere-clock"></span></summary><div id="atmosphere-effects-list"></div></details><section class="atmosphere-region" id="atmosphere-region"><div class="panel-heading">REGION SELECTOR</div><p class="nav-help">Select an area of the composition to reuse in supported effects.</p><button type="button" id="atmosphere-region-toggle" class="outline" aria-pressed="false">Region Selector</button><p class="atmosphere-region-status" id="atmosphere-region-status" aria-live="polite">No region selected.</p></section><div class="parallax-catalogue-intro"><div class="panel-heading">EFFECT CATALOGUE</div><p class="nav-help">Choose an effect, then use Basic settings for the main look and Advanced settings for precision.</p></div><div id="atmosphere-categories"></div></section></aside>
 <section class="work-area"><div class="preview-column"><div class="viewer" id="viewer"><div id="canvas-host"></div><p id="scene-opening" role="status">Opening scene…</p><output id="coordinate-overlay" aria-hidden="true" hidden></output><div class="empty-view" id="empty-view"><div class="empty-preview-content">
   ${icons.image}<span>Start with artwork</span><p>Import PNG, JPEG, or WebP layers for this scene.</p>
   <button type="button" id="preview-import" class="primary-action">Import artwork</button>
   <button type="button" id="empty-example">Open Vinny example</button>
 </div></div><span class="viewer-format" id="format"></span></div><div class="transport"><button id="play" aria-label="Play" title="Play">${icons.play}</button><button id="restart" aria-label="Restart" title="Restart">${icons.reset}</button><span id="clock" title="Minutes:seconds:frames">00:00:00</span><span class="muted" id="duration"></span><input id="scrub" aria-label="Seek" type="range" min="0" max="239" step="1" value="0"><span class="frame-readout" id="frame-label"></span></div><div class="compact-editor-actions" aria-label="Workspace panels"><button type="button" id="show-controls" aria-controls="side-nav" aria-expanded="true">Tools</button><button type="button" id="show-inspector" aria-controls="context-inspector" aria-expanded="false">Inspector</button></div>
 <section id="timeline-panel" aria-label="Movement timeline"><div class="timeline-toolbar"><div><h2>Timeline</h2><span id="timeline-scene"></span><span id="timeline-clock" class="visually-hidden" aria-hidden="true"></span></div></div><div id="effects-list"></div></section></div><aside class="context-inspector" id="context-inspector" aria-labelledby="inspector-title" tabindex="-1"><div class="panel-heading"><span id="inspector-title">LAYER PROPERTIES</span></div><div id="properties"></div><section id="animation-inspector"></section><section id="parallax-inspector"></section><section id="atmosphere-inspector"></section><section id="export-panel" class="export-panel"><label class="field export-quality">Quality<select id="export-quality"><option value="standard" selected>Standard · smaller, faster</option><option value="high">High · sharper, slower</option></select></label><fieldset class="export-scope"><legend>Scope</legend><label><input type="radio" name="export-scope" value="current" checked> Current scene</label><label><input type="radio" name="export-scope" value="all"> All scenes</label></fieldset><p><b id="export-info"></b></p><p id="export-job" hidden></p><button id="export" class="primary-action">Export scene</button><button type="button" id="cancel-export" hidden>Cancel export</button><progress id="export-progress" aria-label="Export progress" max="100" value="0" hidden></progress><p id="export-status" role="status"></p><a id="export-download" hidden>Download again</a><details class="export-requirement"><summary>Export troubleshooting</summary><p>Install FFmpeg and FFprobe, then start StoryStudio with <code>npm run dev:studio</code>.</p></details></section></aside></section></main><div class="toast" id="toast" role="status"></div>`;}
async function withTransition(run:()=>Promise<void>) {
  if (transitioning) return;
  transitioning=true;
  root.dataset.opening='';
  $('canvas-host').setAttribute('aria-busy','true');
  try {
    await editing;
    await run();
  } finally {
    transitioning=false;
    delete root.dataset.opening;
    $('canvas-host').removeAttribute('aria-busy');
  }
}

async function openScene(nextProject:StoryProject, id=nextProject.scenes[0].id, save=false, replacingId?:string) {
  const config=nextProject.scenes.find(candidate=>candidate.id===id)!;
  const nextScene=await createCameraScene($('canvas-host'),config,{deferMount:true});
  await installScene(nextProject,id,nextScene,save,replacingId);
}

async function installScene(nextProject:StoryProject,id:string,nextScene:CameraScene,save:boolean,replacingId?:string) {
  const sameProject=nextProject===project;
  try {
    if (replacingId) {
      await saveInFlight?.catch(()=>{});
      await deleteProject(replacingId);
      savedProjects.delete(replacingId);
      clearTimeout(autosaveTimer);
    } else if (scene && !sameProject) {
      await persist();
    }
    if (save) await storeProject(nextProject);
  } catch (error) {
    nextScene.destroy();
    throw error;
  }

  setPlaying(false);
  animate.stopPicker();
  regionSelector.deactivate();
  scene?.destroy();
  scene=nextScene;
  project=nextProject;
  sceneId=id;
  frame=0;
  $('layer-list').dataset.selected='';
  scene.mount();
  if (!sameProject) {
    revision=savedRevision=0;
    updateUnloadGuard();
    saveStatus(savedProjects.has(project.id)?'Saved locally':'Not saved yet');
  }
  syncSceneFields(true);
  renderLists();
  paint(false);
  regionSelector.refresh();
}

async function restoreProject(replacingId?:string) {
  let skipped=0;
  const candidates=[...savedProjects.values()].filter(item=>item.id!==replacingId)
    .sort((a,b)=>String(b.updatedAt??'').localeCompare(String(a.updatedAt??'')));
  for (const item of candidates) {
    let saved:StoryProject, nextScene:CameraScene;
    try {
      saved=validateProject(await readProject(item.id));
      nextScene=await createCameraScene($('canvas-host'),saved.scenes[0],{deferMount:true});
    } catch (error) {
      skipped++;
      console.warn('Stored StoryStudio project could not be opened',error);
      continue;
    }
    await installScene(saved,saved.scenes[0].id,nextScene,false,replacingId);
    break;
  }
  if (!scene || project.id===replacingId) await openScene(createProject('My New Story'),undefined,false,replacingId);
  const notice=$('project-recovery');
  notice.hidden=!skipped;
  notice.textContent=skipped===1
    ? 'One saved project could not open. It is still in Projects if you want to retry.'
    : 'Some saved projects could not open. They are still in Projects if you want to retry.';
}

function commitScene(next:CameraSceneConfig, onCommit?:()=>void) {
  const target=active();
  const renderer=scene;
  const valid=validateScene(next);
  const operation=editing.then(async()=>{
    await renderer.setConfig(valid);
    Object.assign(target,valid);
    onCommit?.();
    markDirty();
    paint(false);
    renderLayers();
  });
  editing=operation.catch(()=>{});
  return operation;
}
function setText(id:string,value:string) {
  const element=$(id);
  if (element.textContent!==value) element.textContent=value;
}
function syncSceneFields(clearErrors=false) {
  const cfg=active();
  $<HTMLInputElement>('scene-title').value=cfg.title??'';
  $<HTMLInputElement>('scene-duration').value=String(sceneDuration(cfg));
  $<HTMLInputElement>('scene-fps').value=String(cfg.fps);
  setText('format',`${cfg.width} × ${cfg.height} · ${cfg.fps} fps`);
  if (clearErrors) {
    setSceneFieldError('scene-duration');
    setSceneFieldError('scene-fps');
  }
}
function paint(redraw: boolean | void=true) {
  if (!scene) return;
  const cfg=active();
  frame=Math.max(0,Math.min(frame,playbackEnd()));
  scene.renderTime(frame/cfg.fps);
  $('empty-view').hidden=cfg.layers.length>0 || !['story','arrange'].includes(workspace);
  const scrub=$<HTMLInputElement>('scrub'), seconds=frame/cfg.fps, duration=sceneDuration(cfg);
  const secondUnits=usesSecondScrub();
  const frameNumber=Math.min(Math.floor(frame),cfg.totalFrames-1);
  const step=secondUnits?'0.001':'1';
  const max=String(secondUnits?duration:cfg.totalFrames-1);
  if (scrub.step!==step) scrub.step=step;
  if (scrub.max!==max) scrub.max=max;
  const sliderValue=String(secondUnits?Number(seconds.toFixed(3)):frameNumber);
  if (scrub.value!==sliderValue) scrub.value=sliderValue;
  const clock=timecode(frameNumber,cfg.fps);
  const seekDescription=`${seconds.toFixed(2)} of ${duration.toFixed(2)} seconds`;
  if (scrub.getAttribute('aria-valuetext')!==seekDescription) scrub.setAttribute('aria-valuetext',seekDescription);
  setText('clock',clock);
  setText('duration',`/ ${duration.toFixed(2)}s total`);
  setText('frame-label',`FRAME ${frameNumber} / ${cfg.totalFrames-1}`);
  if (redraw) renderLists();
  if (workspace==='animate'||workspace==='effects') animate.updateTime();
  if (workspace==='parallax') parallax.updateTime();
  if (workspace==='atmosphere') atmosphere.updateTime();
  arrangeViewport?.update();
}
type SceneTimingField = 'scene-duration' | 'scene-fps';
function setSceneFieldError(id:SceneTimingField,message='') {
  const error=$(`${id}-error`);
  error.textContent=message;
  error.hidden=!message;
  if (message) $(id).setAttribute('aria-invalid','true');
  else $(id).removeAttribute('aria-invalid');
  if (id==='scene-duration') $('scene-timing-link').hidden=true;
}
function timingConflict(cfg:CameraSceneConfig,end:number) {
  const clips=[
    ...(cfg.cameraMoves??[]).map(m=>({id:m.id,kind:'move',name:moveNames[m.type],end:m.start+m.duration})),
    ...(cfg.layerEffects??[]).map(e=>({id:e.id,kind:'effect',name:layerEffectNames[e.kind],end:e.start+e.duration})),
    ...(cfg.atmosphere??[]).map(e=>({id:e.id,kind:'atmos',name:atmosphereNames[e.kind],end:e.start+e.duration})),
    ...(cfg.animationTracks??[]).map(t=>({id:'',kind:'',name:`Animation track · ${t.property}`,end:Math.max(...t.keyframes.map(k=>k.timeSeconds))})),
  ];
  return clips.find(clip=>clip.end>end+1e-9);
}
function rejectTiming(id:SceneTimingField,message:string,clip?:ReturnType<typeof timingConflict>) {
  setSceneFieldError(id,message);
  const link=$<HTMLButtonElement>('scene-timing-link');
  if (!clip?.id || id!=='scene-duration') return;
  link.hidden=false;
  link.onclick=()=>{
    activateWorkspace('effects');
    document.querySelector<HTMLButtonElement>(`[data-${clip.kind}="${CSS.escape(clip.id)}"] .timeline-bar`)?.focus();
  };
}
function bindSceneFields() {
  const title=$<HTMLInputElement>('scene-title');
  title.onchange=()=>{
    active().title=title.value.trim()||'Untitled scene';
    title.value=active().title!;
    markDirty();
    renderLists();
  };
  for (const id of ['scene-duration','scene-fps'] as const) {
    const field=$<HTMLInputElement>(id);
    field.oninput=()=>setSceneFieldError(id);
    field.onchange=()=>{
      const cfg=active(), value=field.valueAsNumber;
      const durationEdit=id==='scene-duration';
      const fps=durationEdit?cfg.fps:value;
      const seconds=durationEdit?value:sceneDuration(cfg);
      const nextFrames=Math.max(1,Math.round(seconds*fps));
      if (!Number.isFinite(value) || (durationEdit?(value<=0||value>600):(!Number.isInteger(value)||value<1||value>120))) {
        rejectTiming(id,durationEdit?'Enter a duration greater than 0 and up to 600 seconds.':'Enter a whole frame rate from 1 to 120 fps.');
        return;
      }
      if (nextFrames>100000) { rejectTiming(id,'Scene timing cannot exceed 100,000 frames.');return; }
      const clip=timingConflict(cfg,nextFrames/fps);
      if (clip) { rejectTiming(id,`${clip.name} ends at ${clip.end.toFixed(2)} seconds. Retime it before shortening the scene.`,clip);return; }
      const ratio=fps/cfg.fps;
      const tracks=cfg.tracks.map(t=>({
        ...t,
        startFrame:Math.min(nextFrames-1,Math.round(t.startFrame*ratio)),
        endFrame:Math.min(nextFrames-1,Math.round(t.endFrame*ratio)),
      }));
      void commitScene({...cfg,tracks,fps,totalFrames:nextFrames},()=>{
        frame=Math.min(nextFrames-1,Math.round(frame*ratio));
        syncSceneFields(true);
      }).then(renderLists).catch(error=>rejectTiming(id,error.message));
    };
  }
}
function renderLayers(){layersPanel?.render();renderProperties();arrangeViewport?.update();}
function renderProperties(){inspector?.render();}
function selectionIds(){return layersPanel?.selection()??[];}
function download(blob:Blob,name:string){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);}
function exportScope(){return (document.querySelector<HTMLInputElement>('input[name="export-scope"]:checked')?.value==='all')?'all':'current';}
function updateExportInfo(){const el=document.getElementById('export-info');if(!el)return;const cfg=active();const scope=exportScope();const total=project.scenes.reduce((sum,s)=>sum+s.totalFrames/s.fps,0);const seconds=scope==='current'?cfg.totalFrames/cfg.fps:total;el.textContent=scope==='current'?`${cfg.title??'Scene'} · ${seconds.toFixed(2)} seconds`:`${project.scenes.length} scene${project.scenes.length===1?'':'s'} · ${seconds.toFixed(2)} seconds`;const button=document.getElementById('export');if(button)button.textContent=scope==='current'?'Export scene':'Export story';}
function setExportStatus(message:string,error=false){
  setText('export-status',message);
  $('export-status').toggleAttribute('data-error',error);
}
const EXPORT_API='/api/export';
const EXPORT_REQUEST_TIMEOUT_MS=20_000;
const EXPORT_POLL_LIMIT_MS=35*60*1000;

type ExportStatus = {
  id?:string;
  error?:string|boolean;
  status?:string;
  ready?:boolean;
  state?:string;
  progress?:number;
};

async function exportRequest(url:string,init:RequestInit={}):Promise<ExportStatus> {
  const timeout=AbortSignal.timeout(EXPORT_REQUEST_TIMEOUT_MS);
  const signal=init.signal?AbortSignal.any([init.signal,timeout]):timeout;
  let response:Response;
  try {
    response=await fetch(url,{...init,signal});
  } catch (error) {
    init.signal?.throwIfAborted();
    if (timeout.aborted) throw new Error('The export service took too long to respond. Try again.');
    throw new Error('Cannot reach the export service. Start StoryStudio with npm run dev:studio and try again.');
  }
  let payload:ExportStatus;
  try {
    payload=await response.json();
    if (!payload || typeof payload!=='object') throw new Error('Invalid status');
  } catch {
    init.signal?.throwIfAborted();
    if (timeout.aborted) throw new Error('The export service took too long to respond. Try again.');
    throw new Error(`The export service returned an unreadable response (HTTP ${response.status}).`);
  }
  if (!response.ok) throw new Error(typeof payload.error==='string'?payload.error:`Export service returned HTTP ${response.status}.`);
  return payload;
}

async function runVideoExport() {
  const button=$<HTMLButtonElement>('export');
  const cancel=$<HTMLButtonElement>('cancel-export');
  const progress=$<HTMLProgressElement>('export-progress');
  const link=$<HTMLAnchorElement>('export-download');
  if (button.disabled) return;
  const quality=$<HTMLSelectElement>('export-quality');
  const controls=$('export-panel').querySelector('fieldset')!;
  const job=$('export-job');
  const selected=exportScope()==='current'?active():undefined;
  const selectedScenes=selected?[selected]:project.scenes;
  const frames=selectedScenes.reduce((sum,config)=>sum+exportFrameCount(config),0);
  if (frames>MAX_EXPORT_FRAMES) {
    setExportStatus(`Export failed. Select up to ${MAX_EXPORT_DURATION_SECONDS/60} minutes of footage. Try exporting a single scene.`,true);
    return;
  }

  job.textContent=`${$('export-info').textContent} · ${quality.value==='high'?'High':'Standard'} quality`;
  job.hidden=false;
  const shouldRestoreFocus=document.activeElement===button;
  button.disabled=quality.disabled=controls.disabled=true;
  cancel.hidden=false;
  const pollController=new AbortController();
  if (shouldRestoreFocus) cancel.focus();
  cancel.onclick=()=>{
    pollController.abort();
    cancel.disabled=true;
    setExportStatus('Cancelling export…');
  };
  progress.hidden=false;
  progress.removeAttribute('value');
  link.hidden=true;
  link.removeAttribute('href');
  setExportStatus('Preparing export…');
  let jobUrl:string|undefined;
  let stoppedByService=false;
  try {
    const snapshot=validateProject({...project,scenes:selectedScenes});
    const base=(value:string)=>value.normalize('NFKD').replace(/[^\w-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,90)||'video';
    const filename=`${base(snapshot.title)}_${selected?base(selected.title??'scene'):'full-video'}.mp4`;
    const body=JSON.stringify({project:snapshot,sceneId:selected?.id,filename,quality:quality.value});
    if (new Blob([body]).size>MAX_EXPORT_PAYLOAD_BYTES) {
      throw new Error('This export is too large to submit. Try a single scene or smaller source images.');
    }
    const submitted=await exportRequest(EXPORT_API,{method:'POST',headers:{'content-type':'application/json'},body});
    if (typeof submitted.id!=='string'||!submitted.id) throw new Error('The export service did not return a job ID.');
    jobUrl=`${EXPORT_API}/${encodeURIComponent(submitted.id)}`;
    const deadline=Date.now()+EXPORT_POLL_LIMIT_MS;
    let state:ExportStatus;
    do {
      pollController.signal.throwIfAborted();
      if (Date.now()>deadline) throw new Error('Export timed out. Try fewer scenes or a shorter scene.');
      await new Promise(resolve=>setTimeout(resolve,750));
      state=await exportRequest(jobUrl,{signal:pollController.signal});
      if (state.state==='cancelled') pollController.abort();
      pollController.signal.throwIfAborted();
      if (state.error) {
        stoppedByService=true;
        throw new Error(state.status??'The export service could not finish the video.');
      }
      if (typeof state.progress==='number') progress.value=state.progress;
      setExportStatus(state.status??'Rendering…');
    } while (!state.ready);
    stoppedByService=true;
    link.href=`${jobUrl}/file`;
    link.download=filename;
    link.textContent=`Download ${filename} again`;
    link.hidden=false;
    progress.value=100;
    const seconds=selectedScenes.reduce((sum,config)=>sum+sceneDuration(config),0);
    setExportStatus(`Ready · ${seconds.toFixed(2)} seconds · Download started`);
    link.click();
  } catch (error) {
    progress.hidden=true;
    const cancelled=pollController.signal.aborted;
    let stopped=false;
    if (jobUrl && !stoppedByService) {
      const result=await exportRequest(jobUrl,{method:'DELETE'}).catch(()=>undefined);
      stopped=result?.state==='cancelled';
    }
    if (cancelled && stopped) setExportStatus('Export cancelled.');
    else if (cancelled && jobUrl) setExportStatus('Could not confirm cancellation. The export may have already finished.',true);
    else {
      const message=(error as Error).message.replace(/^Export failed[.:]\s*/,'');
      setExportStatus(`Export failed. ${message}`,true);
    }
  } finally {
    cancel.hidden=true;
    cancel.disabled=false;
    cancel.onclick=null;
    button.disabled=quality.disabled=controls.disabled=false;
    if (document.activeElement===cancel || (shouldRestoreFocus && document.activeElement===document.body)) {
      button.focus({preventScroll:true});
    }
  }
}
async function portableCopy() {
  const copy=structuredClone(project);
  const packaged=new Map<string,string>();
  for (const config of copy.scenes) {
    for (const layer of config.layers) {
      if (layer.asset.startsWith('data:')) continue;
      try {
        const original=layer.asset;
        let data=packaged.get(original);
        if (!data) {
          const response=await fetch(original,{signal:AbortSignal.timeout(30_000)});
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          data=await readArtworkData(await response.blob());
          packaged.set(original,data);
        }
        layer.asset=data;
      } catch (error) {
        throw new Error(`Could not include “${layer.name}” in the project copy. Check that the image is available and try again.`,{cause:error});
      }
    }
  }
  return copy;
}
async function importProject(file:File) {
  const data=JSON.parse(await file.text());
  if (data?.project && (data.format!=='storystudio-portable'||data.version!==1)) {
    throw new Error('Unsupported project package version.');
  }
  let incoming=validateProject(data?.project??data);
  if (data.assets) {
    for (const config of incoming.scenes) {
      for (const layer of config.layers) {
        if (Object.hasOwn(data.assets,layer.id)) layer.asset=data.assets[layer.id];
      }
    }
    incoming=validateProject(incoming);
  }
  // Check artwork in later scenes as well before making the import recoverable from storage.
  const checked=new Set<string>();
  for (const config of incoming.scenes) {
    for (const layer of config.layers) {
      if (checked.has(layer.asset)) continue;
      await loadArtwork(layer);
      checked.add(layer.asset);
    }
  }
  incoming.id=uid();
  incoming.title+=` (imported)`;
  await openScene(incoming,undefined,true);
}

function readArtworkData(blob:Blob):Promise<string> {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function importArtwork(files:File[]) {
  const config=active(),layers=[...config.layers],failed=[];
  let lastId='';
  for (const file of files) {
    try {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Unsupported image format');
      const asset=await readArtworkData(file);
      const image=new Image();
      image.src=asset;
      await image.decode();
      lastId=uid();
      layers.push({
        id:lastId,name:file.name.replace(/\.[^.]+$/,'')||'Artwork',asset,
        depth:layers.length/(layers.length+1),order:Math.max(-1,...layers.map(layer=>layer.order??0))+1,
        x:0,y:0,scale:1,rotation:0,opacity:1,visible:true,width:image.naturalWidth,height:image.naturalHeight,
      });
    } catch { failed.push(file.name); }
  }
  if (lastId) await commitScene({...config,layers},()=>{ $('layer-list').dataset.selected=lastId; });
  if (failed.length) toast(`Could not import ${failed.length===1?`“${failed[0]}”`:`${failed.length} images`}. Choose PNG, JPEG, or WebP artwork.`);
}

async function init(){if(new URLSearchParams(location.search).has('render')){const input=window.__CAMERA_INPUT__;if(!input)throw new Error('Render configuration missing');root.innerHTML='<div id="canvas-host"></div>';scene=await createCameraScene($('canvas-host'),input.config);scene.setIntensity(input.intensity??1);window.cameraStudio={ready:true,renderFrame:n=>scene.renderFrame(n),capture:(png=true)=>scene.capture(png),renderTime:n=>scene.renderTime(n),getState:()=>scene.getState(),setIntensity:n=>scene.setIntensity(n),setConfig:config=>scene.setConfig(config)};return;}markup();shell=bindStudioShell(root,()=>!scene);animate.bindPicker();bindSceneFields();
 const applyLive=async ()=>{
   if (!scene || transitioning) return;
   const target=active(),renderer=scene;
   try {
     await renderer.setConfig(target);
     arrangeViewport?.update();
   } catch (error) { toast(String(error)); }
 };
 const commitLive=()=>commitScene(active());
 layerCommands=createLayerCommands({getScene:()=>active(),commit:commitScene,notify:toast,newId:uid,selection:()=>selectionIds(),select:ids=>layersPanel?.select(ids)});
 layersPanel=createLayersPanel({getScene:()=>active(),commands:layerCommands,commit:async(next,message)=>{void message;await commitScene(next);},notify:toast,newId:uid,onSelectionChange:()=>{renderProperties();arrangeViewport?.update();}});
 inspector=createLayerInspector({getScene:()=>active(),commands:layerCommands,selection:()=>selectionIds(),applyLive,commitLive,notify:toast,onGeometry:()=>{}});
 arrangeViewport=createArrangeViewport({getScene:()=>active(),scene:()=>scene,commands:layerCommands,selection:()=>selectionIds(),select:ids=>layersPanel?.select(ids),applyLive,commitLive,notify:toast,reveal:id=>layersPanel?.focusLayer(id),onGeometry:()=>inspector?.sync()});
 $('add-folder').onclick=()=>layersPanel?.addFolder();
 document.addEventListener('layers:selection',()=>{renderProperties();arrangeViewport?.update();});
 for (const type of ['click','change','keydown','pointerdown','dblclick']) {
   root.addEventListener(type,event=>{
     if (!transitioning || (event.target as HTMLElement).id==='cancel-export') return;
     event.preventDefault();
     event.stopImmediatePropagation();
   },true);
 }
 await withTransition(async()=>{
   let storageFailed=false;
   try {
     for (const saved of await readProjects()) rememberProject(saved);
   } catch { storageFailed=true; }
   await restoreProject();
   if (storageFailed) toast('Project storage is unavailable. You can still work and download a project copy.');
 });
 window.cameraStudio={ready:true,renderFrame(n){frame=n;scene.renderFrame(n);paint(false);},capture(png=true){return scene.capture(png);},renderTime(n){frame=n*active().fps;paint(false);},getState:()=>scene.getState(),setIntensity:n=>scene.setIntensity(n),setConfig:config=>scene.setConfig(config),
  regionSelector:{activate:()=>regionSelector.activate(),deactivate:()=>regionSelector.deactivate(),refresh:()=>regionSelector.refresh(),clear:()=>regionSelector.clear(),isActive:()=>regionSelector.isActive(),region:()=>regionSelector.region(),setRegion:region=>regionSelector.setRegion(region),debug:()=>regionSelector.debug()}};
 const projectAction=(id:string,run:()=>Promise<void>)=>{
   $(id).onclick=()=>void run().catch(error=>toast(String(error)));
 };
 projectAction('new-project',()=>withTransition(async()=>{
   const title=prompt('Project title','My New Story');
   if (title!==null) await openScene(createProject(title),undefined,true);
 }));
 projectAction('rename-project',async()=>{
   const title=prompt('Project title',project.title)?.trim();
   if (!title) return;
   project.title=title;
   markDirty();
   renderLists();
   await persist();
 });
 projectAction('save',async()=>{
   await editing;
   await persist(true);
 });
 projectAction('download-project',async()=>{
   const button=$<HTMLButtonElement>('download-project');
   if (button.disabled) return;
   button.disabled=true;
   try {
     const copy=await portableCopy();
     const data=JSON.stringify({format:'storystudio-portable',version:1,project:copy});
     const filename=copy.title.replace(/[^\p{L}\p{N}_-]+/gu,'-').slice(0,90)||'story';
     download(new Blob([data],{type:'application/json'}),`${filename}.story.json`);
     toast('Project copy downloaded');
   } finally { button.disabled=false; }
 });
 projectAction('add-scene',()=>withTransition(async()=>{
   const {width,height,fps}=project.settings;
   const next=createScene(`Scene ${project.scenes.length+1}`,30,width,height,fps);
   await openScene({...project,scenes:[...project.scenes,next]},next.id,true);
 }));
 projectAction('delete-scene',()=>withTransition(async()=>{
   if (project.scenes.length===1 || !confirm(`Delete scene “${active().title}” and all its layers?`)) return;
   await openScene({...project,scenes:project.scenes.filter(item=>item.id!==sceneId)},undefined,true);
 }));
 projectAction('example',()=>withTransition(async()=>{
   const example=exampleProject();
   example.id=uid();
   await openScene(example,undefined,true);
 }));
 $('preview-import').onclick=()=>{
   if (workspace!=='arrange') activateWorkspace('arrange');
   $<HTMLInputElement>('asset-files').click();
 };
 $('empty-example').onclick=()=>$('example').click();
 projectAction('duplicate-project',()=>withTransition(async()=>{
   const copy=structuredClone(project);
   copy.id=uid();
   copy.title+=' (copy)';
   await openScene(copy,undefined,true);
 }));
 projectAction('delete-project',()=>withTransition(async()=>{
   if (confirm(`Permanently delete project “${project.title}” from this browser?`)) await restoreProject(project.id);
 }));
 projectAction('duplicate-scene',()=>withTransition(async()=>{
   const copy=structuredClone(active());
   copy.id=uid();
   copy.title=(copy.title??'Scene')+' (copy)';
   const scenes=[...project.scenes];
   scenes.splice(scenes.findIndex(item=>item.id===sceneId)+1,0,copy);
   await openScene({...project,scenes},copy.id,true);
 }));
 for(const [id,delta] of [['scene-up',-1],['scene-down',1]] as const) $(id).onclick=()=>{
   const i=project.scenes.findIndex(s=>s.id===sceneId),j=i+delta;
   if(j<0||j>=project.scenes.length)return;
   [project.scenes[i],project.scenes[j]]=[project.scenes[j],project.scenes[i]];
   markDirty();
   renderLists();
 };
 const assetFiles=$<HTMLInputElement>('asset-files');
 $('import').onclick=()=>assetFiles.click();
 assetFiles.onchange=()=>{
   const files=Array.from(assetFiles.files??[]);
   assetFiles.value='';
   if (files.length) void withTransition(()=>importArtwork(files)).catch(error=>toast(error.message));
 };
 $('play').onclick=()=>{
   if(!playing&&frame>=playbackEnd())frame=0;
   playbackStarted=performance.now();
   playbackStartFrame=frame;
   setPlaying(!playing);
 };
 $('restart').onclick=()=>{frame=0;playbackStartFrame=0;playbackStarted=performance.now();paint(false);};
 $('scrub').oninput=e=>seekTo(Number((e.target as HTMLInputElement).value)/(usesSecondScrub()?1:active().fps));
 $('export').onclick=()=>void runVideoExport();
 root.querySelectorAll<HTMLInputElement>('input[name="export-scope"]').forEach(input=>input.onchange=updateExportInfo);
 const projectFile=$<HTMLInputElement>('project-file');
 $('open-project').onclick=()=>projectFile.click();
 projectFile.onchange=()=>{
   const file=projectFile.files?.[0];
   projectFile.value='';
   if (file) void withTransition(()=>importProject(file)).catch(error=>toast(`Cannot open project. ${error.message}`));
 };
 document.addEventListener('keydown',e=>{if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||e.repeat||(e.target as HTMLElement).closest('input,select,textarea,button,summary,a,[role=menu],[contenteditable="true"]'))return;let next=frame;if(e.key===' '){e.preventDefault();$('play').click();return;}if(e.key==='ArrowLeft')next--;else if(e.key==='ArrowRight')next++;else if(e.key==='Home')next=0;else if(e.key==='End')next=playbackEnd();else return;e.preventDefault();frame=Math.max(0,Math.min(playbackEnd(),next));paint(false);});
 $('scene-list').addEventListener('dblclick',()=>{const name=prompt('Scene name',active().title);if(name?.trim()){active().title=name.trim();syncSceneFields();markDirty();paint();}});
 let previous=performance.now(),remainder=0;function tick(now:number){if(playing&&usesSecondScrub()){frame=Math.min(active().totalFrames,playbackStartFrame+(now-playbackStarted)*active().fps/1000);paint(false);if(frame===active().totalFrames){setPlaying(false);}}else if(playing){remainder+=(now-previous)*active().fps/1000;const steps=Math.floor(remainder);if(steps){remainder-=steps;const end=playbackEnd();frame=Math.min(end,frame+steps);paint(false);if(frame===end){setPlaying(false);}}}else remainder=0;previous=now;requestAnimationFrame(tick);}requestAnimationFrame(tick);
 for (const [id] of workspaces) root.querySelector<HTMLButtonElement>(`[data-tab="${id}"]`)!.onclick=()=>activateWorkspace(id);
 root.addEventListener('pointerdown',()=>{pointerHeld=true;});
 for (const event of ['pointerup','pointercancel','blur']) window.addEventListener(event,()=>{pointerHeld=false;});
 document.addEventListener('visibilitychange',()=>{
   if (document.hidden && revision!==savedRevision && !transitioning) {
     void persist().catch(()=>{});
   }
 });
 renderLists();}
let pointerHeld=false;
function markDirty(){if(!scene)return;revision++;updateUnloadGuard();saveStatus('Unsaved changes');scheduleAutosave();}
init().catch(e=>{console.error(e);root.textContent=`StoryStudio failed to initialize: ${String(e)}`;});
