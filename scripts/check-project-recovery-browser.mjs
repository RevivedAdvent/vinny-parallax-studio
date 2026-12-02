import assert from 'node:assert/strict';
import { launch } from './runtime.mjs';

const runtime=await launch();
try {
  const page=await runtime.browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(runtime.url);
  await page.waitForFunction(()=>window.cameraStudio?.ready);
  page.once('dialog',dialog=>dialog.accept('Recovery proof'));
  await page.locator('#new-project').click();
  await page.waitForFunction(()=>document.querySelector('#header-project').textContent==='Recovery proof');
  const artwork=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=32;
    canvas.height=24;
    const context=canvas.getContext('2d');
    context.fillStyle='#cd925d';
    context.fillRect(0,0,32,24);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('#asset-files').setInputFiles({
    name:'Amber.png',mimeType:'image/png',buffer:Buffer.from(artwork,'base64'),
  });
  await page.waitForFunction(()=>window.cameraStudio.getState().config.layers.length===1);
  await page.locator('#save').click();
  await page.waitForFunction(()=>document.querySelector('#save-status').textContent==='Saved locally');

  const stored=await page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('storystudio-projects',1);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('projects');
      const request=tx.objectStore('projects').getAll();
      tx.oncomplete=()=>{db.close();resolve(request.result);};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  }));
  assert.equal(stored.length,1);
  const original=stored[0];
  const broken=structuredClone(original.scenes[0]);
  broken.id='missing-art-scene';
  broken.layers[0].asset='/recovery-proof-missing-art.png';
  broken.layers[0].name='Missing artwork';
  await page.route('**/recovery-proof-missing-art.png',route=>route.fulfill({status:404,body:'Image is missing'}));
  const input=page.locator('#project-file');
  const importFile=project=>input.setInputFiles({
    name:'proof.story.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({format:'storystudio-portable',version:1,project})),
  });
  const canvas=await page.locator('#canvas-host canvas').elementHandle();
  const missing=page.locator('#toast.visible').filter({hasText:/Could not load artwork “Missing artwork”/});
  await importFile({...original,title:'Unavailable import',scenes:[original.scenes[0],broken]});
  await missing.waitFor();
  assert.equal(await canvas.evaluate(node=>node===document.querySelector('#canvas-host canvas')),true);
  assert.equal(await page.locator('#header-project').textContent(),'Recovery proof');
  assert.equal(await page.locator('#project-list button').count(),1);

  await importFile({...original,title:'Healthy copy'});
  await page.waitForFunction(()=>document.querySelector('#header-project').textContent==='Healthy copy (imported)');
  assert.equal(await page.locator('#canvas-host canvas').count(),1);
  await page.evaluate(bad=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('storystudio-projects',1);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('projects','readwrite');
      tx.oncomplete=()=>{db.close();resolve();};
      tx.onabort=()=>{db.close();reject(tx.error);};
      tx.objectStore('projects').put(bad);
    };
  }),{...original,id:'unavailable-saved',title:'Unavailable saved story',updatedAt:'2099-01-01T00:00:00Z',scenes:[broken]});

  await page.reload();
  await page.waitForFunction(()=>window.cameraStudio?.ready);
  assert.equal(await page.locator('#header-project').textContent(),'Healthy copy (imported)');
  assert.equal(await page.locator('#project-recovery').isVisible(),true);
  assert.equal(await page.locator('#canvas-host canvas').count(),1);
  await page.getByRole('button',{name:'Unavailable saved story'}).click();
  await missing.waitFor();
  assert.equal(await page.locator('#header-project').textContent(),'Healthy copy (imported)');
  assert.equal(await page.locator('#canvas-host canvas').count(),1);

  const guarded=await page.evaluate(()=>{
    const title=document.querySelector('#scene-title');
    title.value='Retained after reload';
    title.dispatchEvent(new Event('change',{bubbles:true}));
    return !window.dispatchEvent(new Event('beforeunload',{cancelable:true}));
  });
  assert.equal(guarded,true,'unsaved edits register a navigation guard immediately');
  await page.waitForFunction(()=>document.querySelector('#save-status').textContent==='Saved locally');
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
  await page.reload();
  await page.waitForFunction(()=>window.cameraStudio?.ready);
  assert.equal(await page.locator('#scene-title').inputValue(),'Retained after reload');
  assert.equal(await page.locator('#canvas-host canvas').count(),1);

  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('storystudio-projects',1);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('projects','readwrite');
      const projects=tx.objectStore('projects');
      const keys=projects.getAllKeys();
      keys.onsuccess=()=>{
        for (const id of keys.result) {
          if (id!=='unavailable-saved') projects.delete(id);
        }
      };
      tx.oncomplete=()=>{db.close();resolve();};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  }));
  await page.reload();
  await page.waitForFunction(()=>window.cameraStudio?.ready);
  assert.equal(await page.locator('#empty-view').isVisible(),true,'a blank scene is usable when all saved projects fail');
  assert.equal(await page.locator('#project-recovery').isVisible(),true);
  assert.equal(await page.locator('#canvas-host canvas').count(),1);
  assert.deepEqual(errors,[]);
  console.log('Project recovery passed: failed import, saved and blank fallbacks, and durable autosave.');
} finally {
  await runtime.close();
}
