import './style.css';
import './studio/animate.css';
import { createCameraScene, type CameraScene } from './engine/camera-scene.ts';
import { createProject, createScene, exampleProject, validateProject, type StoryProject } from './studio/project.ts';
import type { CameraSceneConfig } from './camera/types.ts';
import { validateScene } from './camera/validate.ts';
import { createAnimateWorkspace } from './studio/animate.ts';
import { createParallaxWorkspace } from './studio/parallax.ts';
import { createAtmosphereWorkspace } from './studio/atmosphere.ts';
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

declare global { interface Window { __CAMERA_INPUT__?: { config: CameraSceneConfig; intensity?: number }; cameraStudio: { ready:boolean; renderFrame:(n:number)=>void; renderTime?:(seconds:number)=>void; capture:(png?:boolean)=>unknown; getState?:()=>unknown; setIntensity?:(n:number)=>void; setConfig?:(config:CameraSceneConfig)=>Promise<void> } } }
const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const root=document.querySelector<HTMLDivElement>('#app')!;
const DB='storystudio-projects',STORE='projects';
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
let liveBusy=false,liveAgain=false;
const uid=()=>crypto.randomUUID();
const parallax=createParallaxWorkspace({getScene:()=>active(),getSceneKey:()=>`${project.id}/${active().id}`,getTime:()=>frame/active().fps,seek:seconds=>{seekTo(seconds);},getArrangeSelection:()=>selectionIds(),notify:toast,commit:async next=>{const valid=validateScene(next);await scene.setConfig(valid);Object.assign(active(),valid);markDirty();paint(false);}});
const atmosphere=createAtmosphereWorkspace({getScene:()=>active(),getSceneKey:()=>`${project.id}/${active().id}`,getTime:()=>frame/active().fps,seek:seconds=>{seekTo(seconds);},notify:toast,commit:async next=>{const valid=validateScene(next);await scene.setConfig(valid);Object.assign(active(),valid);markDirty();paint(false);}});
const animate=createAnimateWorkspace({getScene:()=>active(),getSceneKey:()=>`${project.id}/${active().id}`,getTime:()=>frame/active().fps,getCameraView:()=>scene.getCameraView(),seek:seconds=>{seekTo(seconds);},openCamera:()=>activateWorkspace('animate', true),openParallax:effectId=>openParallaxEffect(effectId),openAtmosphere:effectId=>openAtmosphereEffect(effectId),notify:toast,commit:async next=>{const valid=validateScene(next);await scene.setConfig(valid);Object.assign(active(),valid);markDirty();paint(false);}});
function openParallaxEffect(effectId:string) {
  activateWorkspace('parallax', true);
  parallax.open(effectId);
}
function openAtmosphereEffect(effectId:string) {
  activateWorkspace('atmosphere', true);
  atmosphere.open(effectId);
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
  if (showInspector) shell.setPanel('inspector');
  frame=Math.min(frame,playbackEnd());
  renderLists();
  paint(false);
  if (showInspector) $('context-inspector').focus({preventScroll: true});
}
function active(){return project.scenes.find(s=>s.id===sceneId)??project.scenes[0]!;}
function toast(message:string){const el=$('toast');if(!el)return;el.textContent=message;el.classList.add('visible');clearTimeout(toastTimer);toastTimer=window.setTimeout(()=>el.classList.remove('visible'),4000);}
function playbackEnd(){return active().totalFrames-(usesSecondScrub()?0:1);}
function timecode(f:number,fps=active().fps){return `${Math.floor(f/fps/60).toString().padStart(2,'0')}:${Math.floor(f/fps%60).toString().padStart(2,'0')}:${(f%fps).toString().padStart(2,'0')}`;}
function dbOpen():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE,{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
let autosaveTimer=0;
let revision=0;
function saveStatus(message:string, failed=false) {
  const status=$('save-status');
  if (status.textContent!==message) status.textContent=message;
  status.toggleAttribute('data-error',failed);
}
async function persist(silent=false) {
  clearTimeout(autosaveTimer);
  const savingProject=project;
  const savingRevision=revision;
  try {
    savingProject.updatedAt=new Date().toISOString();
    const snapshot=validateProject(savingProject);
    saveStatus('Saving…');
    const db=await dbOpen();
    try {
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(STORE,'readwrite');
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error);
        tx.objectStore(STORE).put(snapshot);
      });
    } finally { db.close(); }
    if (project===savingProject && revision===savingRevision) saveStatus('Saved locally');
    if (!silent) renderProjects();
  } catch (error) {
    if (project===savingProject && revision===savingRevision) saveStatus('Save failed',true);
    throw error;
  }
}
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer=window.setTimeout(()=>{
    if(pointerHeld){scheduleAutosave();return;}
    void persist(true).catch(error=>toast(`Save failed: ${String(error)}`));
  },700);
}
async function removeProject(id:string){const db=await dbOpen();await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).delete(id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();}
async function allProjects():Promise<StoryProject[]>{const db=await dbOpen();const result=await new Promise<StoryProject[]>((resolve,reject)=>{const r=db.transaction(STORE).objectStore(STORE).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});db.close();return result;}
let listGeneration=0;
function renderProjects(){const generation=++listGeneration;void allProjects().then(items=>{if(generation!==listGeneration)return;const fragment=document.createDocumentFragment();const all=[...items.filter(x=>x.id!==project.id),project];for(const x of all){const b=document.createElement('button');b.className='nav-item'+(x.id===project.id?' selected':'');b.dataset.projectId=x.id;b.setAttribute('aria-current',String(x.id===project.id));b.textContent=x.title;b.onclick=()=>{if(x.id===project.id)return;void persist().then(()=>{project=x;saveStatus('Saved locally');sceneId=project.scenes[0]?.id??'';$('layer-list').dataset.selected='';return switchScene();}).catch(e=>toast(`Save failed: ${String(e)}`));};fragment.append(b);}$('project-list').replaceChildren(fragment);}).catch(e=>console.error('Project list failed',e));}
function renderLists(){
 renderProjects();
 renderLayers();
 $('header-project').textContent=project.title;$('sidebar-project').textContent=project.title;
 const cfg=active();$('header-scene').textContent=cfg.title??'Untitled scene';$('scene-summary').textContent=`${project.scenes.length} scene${project.scenes.length===1?'':'s'} · ${cfg.width}×${cfg.height}`;$('scene-count').textContent=String(project.scenes.length);
 const list=$('scene-list');list.replaceChildren();project.scenes.forEach((s,i)=>{const b=document.createElement('button');b.className='scene-item'+(s.id===sceneId?' selected':'');b.dataset.sceneId=s.id;b.setAttribute('aria-current',String(s.id===sceneId));b.innerHTML=`<span>${String(i+1).padStart(2,'0')}</span> ${escapeHtml(s.title??'Untitled scene')} <small>${(s.totalFrames/s.fps).toFixed(1)}s</small>`;b.onclick=()=>{if(sceneId!==s.id){sceneId=s.id;void switchScene();}};list.append(b);});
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
 <main class="studio-shell" id="studio-workspace"><aside class="side-nav" id="side-nav" tabindex="-1" aria-label="Workspace controls"><section class="nav-pane story-pane"><div class="panel-heading">PROJECTS</div><div id="project-list"></div><div class="project-card"><b id="sidebar-project"></b><div class="scene-summary" id="scene-summary"></div></div><div class="panel-heading scene-heading">SCENES <span id="scene-count"></span><button id="add-scene" title="Create a blank scene">${icons.add} Scene</button></div><div id="scene-list"></div><div class="row-actions"><button id="scene-up" title="Move scene earlier">${icons.front} Earlier</button><button id="scene-down" title="Move scene later">${icons.back} Later</button></div><div class="row-actions"><button id="duplicate-scene">Duplicate</button><button id="delete-scene">Delete</button></div><label class="field scene-field">Scene title<input id="scene-title"></label><label class="field scene-field">Duration · seconds<input id="scene-duration" type="number" min="1" max="600" aria-describedby="scene-duration-error"></label><p class="scene-field-error" id="scene-duration-error" role="alert" hidden></p><button type="button" id="scene-timing-link" hidden>Review in Timeline</button><label class="field scene-field">Frame rate · fps<input id="scene-fps" type="number" min="1" max="120" aria-describedby="scene-fps-error"></label><p class="scene-field-error" id="scene-fps-error" role="alert" hidden></p></section><section class="nav-pane arrange-pane"><div class="panel-heading">LAYERS <span class="heading-actions"><button id="add-folder" title="Create a folder to group layers">${icons.add} Folder</button><button id="import" title="Import artwork images">${icons.add} Import</button></span><input id="asset-files" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden></div><div class="layer-meta-row"><span id="layer-meta"></span><label class="layer-search" id="layer-search-wrap"><span class="search-glyph" aria-hidden="true">${icons.search}</span><input id="layer-search" type="search" placeholder="Filter layers" aria-label="Filter layers"></label></div><div class="layer-list" id="layer-list" role="tree" aria-label="Layers"></div><p class="nav-help arrange-help">Drag to restack. Drop a layer on a folder to group it. Use Layer actions to reorder without dragging. Adjust depth in Parallax.</p></section><section class="nav-pane animate-pane"><div class="coordinate-controls"><button type="button" id="coordinate-picker" class="outline" aria-pressed="false">Coordinate picker</button><output id="coordinate-readout" aria-live="polite">Turn on the picker, then select a point in the preview.</output></div><details id="applied-camera" class="applied-effects"><summary class="applied-summary"><span class="applied-glyph" aria-hidden="true"></span><span class="applied-label">APPLIED EFFECTS</span><span class="applied-count" id="animate-count">0</span><span class="applied-clock" id="animate-clock"></span></summary><div id="animation-effects-list"></div></details><details id="camera-basic-moves" class="effect-category"><summary class="effect-category-head"><span class="effect-category-name">Basic cinematic moves</span><span class="effect-category-count" id="camera-basic-count"></span></summary><div id="animation-targets"></div></details><details id="camera-spatial-moves" class="effect-category"><summary class="effect-category-head"><span class="effect-category-name">Spatial and reveal moves</span><span class="effect-category-count" id="camera-spatial-count"></span></summary><div id="spatial-moves-targets"></div></details><details id="camera-advanced-moves" class="effect-category"><summary class="effect-category-head"><span class="effect-category-name">Stylized and advanced moves</span><span class="effect-category-count" id="camera-advanced-count"></span></summary><div id="advanced-moves-targets"></div></details></section><section class="nav-pane parallax-pane"><details id="applied-parallax" class="applied-effects"><summary class="applied-summary"><span class="applied-glyph" aria-hidden="true"></span><span class="applied-label">APPLIED EFFECTS</span><span class="applied-count" id="parallax-count">0</span><span class="applied-clock" id="parallax-clock"></span></summary><div id="parallax-effects-list"></div></details><div class="parallax-catalogue-intro"><div class="panel-heading">EFFECT CATALOGUE</div><p class="nav-help">Choose a technique, then use Basic settings for the main look and Advanced settings for precision.</p></div><div id="parallax-categories"></div></section><section class="nav-pane atmosphere-pane"><details id="applied-atmosphere" class="applied-effects"><summary class="applied-summary"><span class="applied-glyph" aria-hidden="true"></span><span class="applied-label">APPLIED EFFECTS</span><span class="applied-count" id="atmosphere-count">0</span><span class="applied-clock" id="atmosphere-clock"></span></summary><div id="atmosphere-effects-list"></div></details><div class="parallax-catalogue-intro"><div class="panel-heading">EFFECT CATALOGUE</div><p class="nav-help">Choose an effect, then use Basic settings for the main look and Advanced settings for precision.</p></div><div id="atmosphere-categories"></div></section></aside>
 <section class="work-area"><div class="preview-column"><div class="viewer" id="viewer"><div id="canvas-host"></div><output id="coordinate-overlay" aria-hidden="true" hidden></output><div class="empty-view" id="empty-view"><div class="empty-preview-content">
   ${icons.image}<span>Start with artwork</span><p>Import PNG, JPEG, or WebP layers for this scene.</p>
   <button type="button" id="preview-import" class="primary-action">Import artwork</button>
   <button type="button" id="empty-example">Open Vinny example</button>
 </div></div><span class="viewer-format" id="format"></span></div><div class="transport"><button id="play" aria-label="Play" title="Play">${icons.play}</button><button id="restart" aria-label="Restart" title="Restart">${icons.reset}</button><span id="clock" title="Minutes:seconds:frames">00:00:00</span><span class="muted" id="duration"></span><input id="scrub" aria-label="Seek" type="range" min="0" max="239" step="1" value="0"><span class="frame-readout" id="frame-label"></span></div><div class="compact-editor-actions" aria-label="Workspace panels"><button type="button" id="show-controls" aria-controls="side-nav" aria-expanded="true">Tools</button><button type="button" id="show-inspector" aria-controls="context-inspector" aria-expanded="false">Inspector</button></div>
 <section id="timeline-panel" aria-label="Movement timeline"><div class="timeline-toolbar"><div><h2>Timeline</h2><span id="timeline-scene"></span><span id="timeline-clock" class="visually-hidden" aria-hidden="true"></span></div></div><div id="effects-list"></div></section></div><aside class="context-inspector" id="context-inspector" aria-labelledby="inspector-title" tabindex="-1"><div class="panel-heading"><span id="inspector-title">LAYER PROPERTIES</span></div><div id="properties"></div><section id="animation-inspector"></section><section id="parallax-inspector"></section><section id="atmosphere-inspector"></section><section id="export-panel" class="export-panel"><label class="field export-quality">Quality<select id="export-quality"><option value="standard" selected>Standard · smaller, faster</option><option value="high">High · sharper, slower</option></select></label><fieldset class="export-scope"><legend>Scope</legend><label><input type="radio" name="export-scope" value="current" checked> Current scene</label><label><input type="radio" name="export-scope" value="all"> All scenes</label></fieldset><p><b id="export-info"></b></p><p id="export-job" hidden></p><button id="export" class="primary-action">Export scene</button><progress id="export-progress" aria-label="Export progress" max="100" value="0" hidden></progress><p id="export-status" role="status"></p><a id="export-download" hidden>Download again</a><details class="export-requirement"><summary>Export troubleshooting</summary><p>Install FFmpeg and FFprobe, then start StoryStudio with <code>npm run dev:studio</code>.</p></details></section></aside></section></main><div class="toast" id="toast" role="status"></div>`;}
let switchGeneration=0;
async function switchScene(){const generation=++switchGeneration,cfg=active();setPlaying(false);frame=0;const old=scene;if(old){scene=undefined!;old.destroy();}try{const next=await createCameraScene($('canvas-host'),cfg);if(generation!==switchGeneration){next.destroy();return;}scene=next;syncSceneFields(true);renderLists();paint();}catch(e){toast(`Scene open failed: ${String(e)}`);throw e;}}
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
  if (redraw) { renderLists(); renderLayers(); }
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
      cfg.tracks=cfg.tracks.map(t=>({
        ...t,
        startFrame:Math.min(nextFrames-1,Math.round(t.startFrame*ratio)),
        endFrame:Math.min(nextFrames-1,Math.round(t.endFrame*ratio)),
      }));
      cfg.fps=fps;
      cfg.totalFrames=nextFrames;
      frame=Math.min(nextFrames-1,Math.round(frame*ratio));
      syncSceneFields(true);
      markDirty();
      void scene.setConfig(cfg).then(()=>paint()).catch(error=>toast(String(error)));
    };
  }
}
function renderLayers(){layersPanel?.render();renderProperties();arrangeViewport?.update();}
function renderProperties(){inspector?.render();}
function selectionIds(){return layersPanel?.selection()??[];}
function download(blob:Blob,name:string){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);}
function exportScope(){return (document.querySelector<HTMLInputElement>('input[name="export-scope"]:checked')?.value==='all')?'all':'current';}
function updateExportInfo(){const el=document.getElementById('export-info');if(!el)return;const cfg=active();const scope=exportScope();const total=project.scenes.reduce((sum,s)=>sum+s.totalFrames/s.fps,0);const seconds=scope==='current'?cfg.totalFrames/cfg.fps:total;el.textContent=scope==='current'?`${cfg.title??'Scene'} · ${seconds.toFixed(2)} seconds`:`${project.scenes.length} scene${project.scenes.length===1?'':'s'} · ${seconds.toFixed(2)} seconds`;const button=document.getElementById('export');if(button)button.textContent=scope==='current'?'Export scene':'Export story';}
function setExportStatus(message:string,error=false){const status=document.getElementById('export-status')!;status.textContent=message;status.toggleAttribute('data-error',error);}
const EXPORT_API='/api/export';
const EXPORT_REQUEST_TIMEOUT_MS=20000;
const EXPORT_POLL_LIMIT_MS=15*60*1000;
let exportUrl:string|undefined;
function releaseDownload(link:HTMLAnchorElement){if(exportUrl){URL.revokeObjectURL(exportUrl);exportUrl=undefined;}link.removeAttribute('href');}
async function exportFetch(url:string,init:RequestInit={}):Promise<Response>{const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),EXPORT_REQUEST_TIMEOUT_MS);try{return await fetch(url,{...init,signal:controller.signal});}catch(error){if((error as Error).name==='AbortError')throw new Error('Export service did not respond in time. Check that the export server is running.');throw new Error('Cannot reach the export service. Check Export troubleshooting, then try again.');}finally{clearTimeout(timer);}}
async function readExportJson(response:Response):Promise<any>{const text=await response.text();try{return JSON.parse(text);}catch{throw new Error(`Export service returned an unreadable response (HTTP ${response.status}).`);}}
async function runVideoExport(){
  const scope=exportScope();
  const button=$<HTMLButtonElement>('export'),progress=$<HTMLProgressElement>('export-progress'),link=$<HTMLAnchorElement>('export-download');
  if(button.disabled)return;
  const quality=$<HTMLSelectElement>('export-quality');
  const scopeControls=$('export-panel').querySelector('fieldset')!;
  const job=$('export-job');
  const selectedId=scope==='current'?active().id:undefined;
  const qualityValue=quality.value;
  const jobTitle=project.title;
  job.textContent=`${$('export-info').textContent} · ${qualityValue==='high'?'High':'Standard'} quality`;
  job.hidden=false;
  button.disabled=quality.disabled=scopeControls.disabled=true;
  progress.hidden=false;progress.removeAttribute('value');link.hidden=true;releaseDownload(link);
  setExportStatus('Preparing export…');
  try{
    const snapshot=validateProject(project);
    const selected=snapshot.scenes.find(s=>s.id===selectedId);
    const total=snapshot.scenes.reduce((sum,s)=>sum+s.totalFrames/s.fps,0);
    const seconds=selected?selected.totalFrames/selected.fps:total;
    await persist(true).catch(error=>toast(`Save failed: ${String(error)}`));
    const base=(value:string)=>value.normalize('NFKD').replace(/[^\w-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,90)||'video';
    const filename=`${base(jobTitle)}_${selected?base(selected.title??'scene'):'full-video'}.mp4`;
    const response=await exportFetch(EXPORT_API,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({project:snapshot,sceneId:selected?.id,filename,quality:qualityValue})});
    const payload=await readExportJson(response);
    if(!response.ok)throw new Error(String(payload.error??`Export service returned ${response.status}`));
    const id=String(payload.id??'');if(!id)throw new Error('Export service did not return a job id.');
    const started=Date.now();let state:any;
    do{
      if(Date.now()-started>EXPORT_POLL_LIMIT_MS)throw new Error('Export timed out after 15 minutes.');
      await new Promise(resolve=>setTimeout(resolve,1000));
      const poll=await exportFetch(`${EXPORT_API}/${id}`);const pollBody=await readExportJson(poll);
      if(!poll.ok)throw new Error(String(pollBody.error??'Lost connection to export service'));
      state=pollBody;
      const determinate=state.phase==='preparing'||state.phase==='verifying'||state.phase==='ready';
      if(determinate&&typeof state.progress==='number')progress.value=state.progress;else progress.removeAttribute('value');
      setExportStatus(state.status??'Rendering…');
      if(state.error)throw new Error(state.status??'Export failed');
    }while(!state.ready);
    const fileResponse=await exportFetch(`${EXPORT_API}/${id}/file`);
    if(!fileResponse.ok){const body=await readExportJson(fileResponse);throw new Error(String(body.error??'Export file could not be downloaded'));}
    const blob=await fileResponse.blob();
    const url=URL.createObjectURL(blob);exportUrl=url;
    link.href=url;link.download=filename;link.textContent=`Download ${filename} again`;link.hidden=false;
    progress.value=100;
    setExportStatus(`Ready · ${seconds.toFixed(2)} seconds · MP4 verified. Download started.`);
    link.click();
  }catch(error){progress.hidden=true;setExportStatus(`Export failed: ${(error as Error).message}`,true);}
  finally{button.disabled=quality.disabled=scopeControls.disabled=false;}
}
async function portableCopy(){ const copy=structuredClone(project);for(const s of copy.scenes)for(const l of s.layers){if(!l.asset.startsWith('data:')){const response=await fetch(l.asset);if(!response.ok)throw new Error(`Cannot package asset ${l.name}`);const blob=await response.blob();l.asset=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);});}}return copy;}
async function importProject(file:File){const data=JSON.parse(await file.text());if(data.project&&(data.format!=='storystudio-portable'||data.version!==1))throw new Error('Unsupported project package version');const incoming=validateProject(data.project??data);if(data.assets)for(const s of incoming.scenes)for(const l of s.layers)if(data.assets[l.id])l.asset=data.assets[l.id];await persist();incoming.id=uid();incoming.title=`${incoming.title} (imported)`;project=incoming;sceneId=project.scenes[0]?.id??'';await persist();await switchScene();}
async function init(){if(new URLSearchParams(location.search).has('render')){const input=window.__CAMERA_INPUT__;if(!input)throw new Error('Render configuration missing');root.innerHTML='<div id="canvas-host"></div>';scene=await createCameraScene($('canvas-host'),input.config);scene.setIntensity(input.intensity??1);window.cameraStudio={ready:true,renderFrame:n=>scene.renderFrame(n),capture:(png=true)=>scene.capture(png),renderTime:n=>scene.renderTime(n),getState:()=>scene.getState(),setIntensity:n=>scene.setIntensity(n),setConfig:config=>scene.setConfig(config)};return;}markup();shell=bindStudioShell(root,()=>!scene);animate.bindPicker();bindSceneFields();
 const commitScene=async (next: CameraSceneConfig)=>{const valid=validateScene(next);await scene.setConfig(valid);Object.assign(active(),valid);markDirty();paint(false);renderLayers();};
 const applyLive=async ()=>{if(!scene)return;if(liveBusy){liveAgain=true;return;}liveBusy=true;try{await scene.setConfig(active());}catch(error){toast(String(error));}finally{liveBusy=false;}if(liveAgain){liveAgain=false;await applyLive();}arrangeViewport?.update();};
 const commitLive=async ()=>{const valid=validateScene(active());await scene.setConfig(valid);Object.assign(active(),valid);markDirty();paint(false);renderLayers();};
 layerCommands=createLayerCommands({getScene:()=>active(),commit:commitScene,notify:toast,newId:uid,selection:()=>selectionIds(),select:ids=>layersPanel?.select(ids)});
 layersPanel=createLayersPanel({getScene:()=>active(),commands:layerCommands,commit:async(next,message)=>{void message;await commitScene(next);},notify:toast,newId:uid,onSelectionChange:()=>{renderProperties();arrangeViewport?.update();}});
 inspector=createLayerInspector({getScene:()=>active(),commands:layerCommands,selection:()=>selectionIds(),applyLive,commitLive,notify:toast,onGeometry:()=>{}});
 arrangeViewport=createArrangeViewport({getScene:()=>active(),scene:()=>scene,commands:layerCommands,selection:()=>selectionIds(),select:ids=>layersPanel?.select(ids),applyLive,commitLive,notify:toast,reveal:id=>layersPanel?.focusLayer(id),onGeometry:()=>inspector?.sync()});
 $('add-folder').onclick=()=>layersPanel?.addFolder();
 document.addEventListener('layers:selection',()=>{renderProperties();arrangeViewport?.update();});
 const saved=await allProjects().catch(()=>[]);
 // Restore the most recently saved project. IndexedDB returns records in key
 // order, so picking saved[0] could silently reopen an older or unrelated story.
 saved.sort((a,b)=>String(b.updatedAt??'').localeCompare(String(a.updatedAt??'')));
 project=saved[0]??createProject('My New Story');sceneId=project.scenes[0]!.id;if (saved.length) saveStatus('Saved locally');await switchScene();window.cameraStudio={ready:true,renderFrame(n){frame=n;scene.renderFrame(n);paint(false);},capture(png=true){return scene.capture(png);},renderTime(n){frame=n*active().fps;paint(false);},getState:()=>scene.getState(),setIntensity:n=>scene.setIntensity(n),setConfig:config=>scene.setConfig(config)};
 const projectAction=(id:string,run:()=>Promise<void>)=>{
   $(id).onclick=()=>void run().catch(error=>toast(String(error)));
 };
 projectAction('new-project',async()=>{
   const title=prompt('Project title','My New Story');
   if (title===null) return;
   await persist();
   project=createProject(title);
   sceneId=project.scenes[0]!.id;
   await persist();
   $('layer-list').dataset.selected='';
   await switchScene();
 });
 projectAction('rename-project',async()=>{
   const title=prompt('Project title',project.title)?.trim();
   if (!title) return;
   project.title=title;
   markDirty();
   renderLists();
   await persist();
 });
 projectAction('save',()=>persist());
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
 projectAction('add-scene',async()=>{
   const next=createScene(`Scene ${project.scenes.length+1}`,30,project.settings.width,project.settings.height,project.settings.fps);
   project.scenes.push(next);sceneId=next.id;markDirty();
   await switchScene();
 });
 projectAction('delete-scene',async()=>{
   if (project.scenes.length===1 || !confirm(`Delete scene “${active().title}” and all its layers?`)) return;
   project.scenes=project.scenes.filter(s=>s.id!==sceneId);sceneId=project.scenes[0]!.id;markDirty();
   await switchScene();
 });
 projectAction('example',async()=>{
   await persist();
   project=exampleProject();project.id=uid();sceneId=project.scenes[0]!.id;
   await persist();
   await switchScene();
 });
 $('preview-import').onclick=()=>{
   if (workspace!=='arrange') activateWorkspace('arrange');
   $<HTMLInputElement>('asset-files').click();
 };
 $('empty-example').onclick=()=>$('example').click();
 projectAction('duplicate-project',async()=>{
   await persist();
   project=structuredClone(project);project.id=uid();project.title+=' (copy)';sceneId=project.scenes[0].id;
   await persist();
   $('layer-list').dataset.selected='';
   await switchScene();
 });
 projectAction('delete-project',async()=>{
   if (!confirm(`Permanently delete project “${project.title}” from this browser?`)) return;
   clearTimeout(autosaveTimer);
   await removeProject(project.id);
   const saved=await allProjects();
   project=saved[0]??createProject('Untitled Story');sceneId=project.scenes[0].id;
   saveStatus(saved.length?'Saved locally':'Not saved yet');
   await switchScene();
 });
 projectAction('duplicate-scene',async()=>{
   const copy=structuredClone(active());copy.id=uid();copy.title=(copy.title??'Scene')+' (copy)';
   const index=project.scenes.findIndex(s=>s.id===sceneId);
   project.scenes.splice(index+1,0,copy);sceneId=copy.id;
   $('layer-list').dataset.selected='';markDirty();
   await switchScene();
 });
 for(const [id,delta] of [['scene-up',-1],['scene-down',1]] as const) $(id).onclick=()=>{
   const i=project.scenes.findIndex(s=>s.id===sceneId),j=i+delta;
   if(j<0||j>=project.scenes.length)return;
   [project.scenes[i],project.scenes[j]]=[project.scenes[j],project.scenes[i]];
   markDirty();
   renderLists();
 };
 $('import').onclick=()=>$<HTMLInputElement>('asset-files').click();$('asset-files').onchange=async()=>{const files=Array.from($<HTMLInputElement>('asset-files').files??[]);for(const file of files){if(!/^image\/(png|jpeg|webp)$/.test(file.type))continue;const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(r.error);r.readAsDataURL(file);});const image=new Image();try{await new Promise<void>((resolve,reject)=>{image.onload=()=>resolve();image.onerror=()=>reject(new Error(`Cannot decode ${file.name}`));image.src=data;});const cfg=active();const layer={id:uid(),name:file.name.replace(/\.[^.]+$/,'')||'Artwork',asset:data,depth:cfg.layers.length?Math.min(1,cfg.layers.length/(cfg.layers.length+1)):0,order:Math.max(-1,...cfg.layers.map(l=>l.order??0))+1,x:0,y:0,scale:1,rotation:0,opacity:1,visible:true,width:image.naturalWidth,height:image.naturalHeight};cfg.layers.push(layer);try{await scene.setConfig(cfg);}catch(error){cfg.layers=cfg.layers.filter(l=>l.id!==layer.id);throw error;}$('layer-list').dataset.selected=layer.id;markDirty();}catch(error){toast(`Import failed: ${String(error)}`);}}$<HTMLInputElement>('asset-files').value='';paint();};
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
   if (file) void importProject(file).catch(error=>toast(`Cannot open project: ${String(error)}`));
 };
 document.addEventListener('keydown',e=>{if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||e.repeat||(e.target as HTMLElement).closest('input,select,textarea,button,summary,a,[role=menu],[contenteditable="true"]'))return;let next=frame;if(e.key===' '){e.preventDefault();$('play').click();return;}if(e.key==='ArrowLeft')next--;else if(e.key==='ArrowRight')next++;else if(e.key==='Home')next=0;else if(e.key==='End')next=playbackEnd();else return;e.preventDefault();frame=Math.max(0,Math.min(playbackEnd(),next));paint(false);});
 $('scene-list').addEventListener('dblclick',()=>{const name=prompt('Scene name',active().title);if(name?.trim()){active().title=name.trim();syncSceneFields();markDirty();paint();}});
 let previous=performance.now(),remainder=0;function tick(now:number){if(playing&&usesSecondScrub()){frame=Math.min(active().totalFrames,playbackStartFrame+(now-playbackStarted)*active().fps/1000);paint(false);if(frame===active().totalFrames){setPlaying(false);}}else if(playing){remainder+=(now-previous)*active().fps/1000;const steps=Math.floor(remainder);if(steps){remainder-=steps;const end=playbackEnd();frame=Math.min(end,frame+steps);paint(false);if(frame===end){setPlaying(false);}}}else remainder=0;previous=now;requestAnimationFrame(tick);}requestAnimationFrame(tick);
 for (const [id] of workspaces) root.querySelector<HTMLButtonElement>(`[data-tab="${id}"]`)!.onclick=()=>activateWorkspace(id);
 root.addEventListener('pointerdown',()=>{pointerHeld=true;});
 for (const event of ['pointerup','pointercancel','blur']) window.addEventListener(event,()=>{pointerHeld=false;});
 renderLists();}
let pointerHeld=false;
function markDirty(){if(!scene)return;revision++;saveStatus('Unsaved changes');scheduleAutosave();}
init().catch(e=>{console.error(e);root.textContent=`StoryStudio failed to initialize: ${String(e)}`;});