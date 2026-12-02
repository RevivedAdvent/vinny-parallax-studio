import { launch } from './runtime.mjs';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const runtime = await launch(), errors = [];
const outDir = resolve('output/atmosphere');
await mkdir(outDir, { recursive: true });
try {
  const width = 1363, height = 768;
  const assets = ['01-background.png', '02-layer 1.png', '03-layer 2.png', '04-layer 3.png'];
  const config = {
    version: 1, id: 'atmosphere-preview', width, height, fps: 24, totalFrames: 240, tracks: [],
    camera: { baseZoom: 1, maxRoll: 180, anchor: { x: width / 2, y: height / 2 },
      limits: { x: { min: -width, max: width }, y: { min: -height, max: height }, zoom: { min: .25, max: 4 }, roll: { min: -30, max: 30 } } },
    layers: assets.map((asset, i) => ({ id: `l${i}`, name: asset, asset: '/test-images/' + encodeURIComponent(asset), depth: i / (assets.length - 1), order: i, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 })),
  };

  // Phase 1: renderer accuracy with real artwork on the deterministic render page.
  const page = await runtime.browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(cfg => { window.__CAMERA_INPUT__ = { config: cfg }; }, config);
  await page.goto(runtime.url + '/?render=1');
  await page.waitForFunction(() => window.cameraStudio?.ready);
  const set = cfg => page.evaluate(cfg => window.cameraStudio.setConfig(cfg), cfg);
  const render = t => page.evaluate(t => window.cameraStudio.renderTime(t), t);
  const state = () => page.evaluate(() => window.cameraStudio.getState());
  const png = () => page.evaluate(() => window.cameraStudio.capture().png);
  const hash = async () => {
    const data = await png();
    return page.evaluate(async data => {
      const bytes = Uint8Array.from(atob(data.split(',')[1]), c => c.charCodeAt(0));
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    }, data);
  };
  await render(0);
  const neutral = await hash();
  const at = (kind, extra = {}) => ({ id: `effect-${kind}`, kind, start: 0, duration: 4, target: ['foliage', 'clouds', 'defocus'].includes(kind) ? 'layers' : 'scene', layerIds: ['l3'], ...extra });

  const kinds = ['fog', 'haze', 'rays', 'dust', 'depthBlur', 'light', 'defocus', 'leaves', 'foliage', 'clouds', 'rain', 'snow', 'fireflies', 'waterfall'];
  for (const kind of kinds) {
    await set({ ...config, atmosphere: [at(kind)] });
    await render(1.5);
    const current = await state();
    assert.ok(current.atmosphere, `${kind} exposes atmosphere state`);
    const overlayKinds = ['fog', 'rays', 'dust', 'leaves', 'rain', 'snow', 'fireflies', 'waterfall'];
    if (overlayKinds.includes(kind)) assert.ok(current.atmosphere.overlays.length > 0, `${kind} renders an overlay`);
    if (kind === 'waterfall') assert.ok(current.atmosphere.overlays.some(o => o.type === 'particles') && current.atmosphere.overlays.some(o => o.type === 'ripples'));
    if (kind === 'haze') assert.ok(current.atmosphere.layers.l0.desaturate > 0 && current.atmosphere.layers.l3.desaturate === 0, 'haze stays on distant planes');
    if (kind === 'depthBlur') assert.ok(current.atmosphere.layers.l3.blur >= 0 && current.atmosphere.layers.l0.blur > current.atmosphere.layers.l3.blur, 'depth blur separates planes');
    if (kind === 'defocus') assert.ok(current.atmosphere.layers.l3.blur > 0, 'defocus softens the foreground');
    if (kind === 'foliage') assert.notEqual(current.transforms[3].roll, 0, 'foliage moves its target layer');
    if (kind === 'clouds') assert.ok(Math.abs(current.transforms[3].x - width / 2) > .01, 'clouds drift their target layer');
    if (kind === 'light') assert.notEqual(current.atmosphere.sceneBrightness, 1);
    const frame = await hash();
    assert.notEqual(frame, neutral, `${kind} changes rendered pixels`);
    const first = await hash();
    await render(3.6); await render(1.5);
    assert.equal(await hash(), first, `${kind} is seek-deterministic`);
    assert.deepEqual(current.config.layers.map(l => [l.id, l.x, l.y, l.rotation, l.scale]), config.layers.map(l => [l.id, l.x, l.y, l.rotation, l.scale]), `${kind} never mutates artwork transform data`);
    const image = await png();
    await writeFile(resolve(outDir, `${kind}.png`), Buffer.from(image.split(',')[1], 'base64'));
  }

  // Particle caps and seed independence.
  await set({ ...config, atmosphere: [at('rain', { count: 100000, seed: 3 })] });
  await render(1.5);
  let rain = (await state()).atmosphere.overlays.find(o => o.type === 'particles');
  assert.equal(rain.particles.length, 160, 'rain is capped');
  await set({ ...config, atmosphere: [at('rain', { count: 100000, seed: 4 })] });
  await render(1.5);
  const seeded = (await state()).atmosphere.overlays.find(o => o.type === 'particles');
  assert.notDeepEqual(seeded.particles, rain.particles, 'seed changes the particle layout');

  // Removing atmosphere restores the exact neutral frame.
  await set({ ...config });
  await render(0);
  assert.equal(await hash(), neutral, 'deleting all atmosphere restores the neutral frame');

  // Rotated regions: determinism, region clipping and rendering-position routing.
  const regionDust = extra => at('dust', { count: 60, regionX: .3, regionY: .3, regionWidth: .3, regionHeight: .3, ...extra });
  await set({ ...config, atmosphere: [regionDust({ regionRotation: 0 })] });
  await render(1.5);
  const flatRegion = await hash();
  const flatImage = await png();
  await set({ ...config, atmosphere: [regionDust({ regionRotation: 35 })] });
  await render(1.5);
  const rotatedRegion = await hash();
  const rotatedImage = await png();
  assert.notEqual(rotatedRegion, flatRegion, 'region rotation changes the rendered particles');
  await render(0.4); await render(1.5);
  assert.equal(await hash(), rotatedRegion, 'rotated regions stay seek-deterministic');

  // Pixels outside the rotated rectangle must stay at the neutral frame value.
  const outsideDiff = await page.evaluate(async ({ neutralImage, regionImage, w, h }) => {
    const load = src => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image); image.onerror = reject; image.src = src;
    });
    const [a, b] = await Promise.all([load(neutralImage), load(regionImage)]);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const context = canvas.getContext('2d');
    const pixels = image => { context.clearRect(0, 0, w, h); context.drawImage(image, 0, 0, w, h); return context.getImageData(0, 0, w, h).data; };
    const base = pixels(a), region = pixels(b);
    // Well outside the rotated region's bounding box (region is 30%..60% of the frame).
    let differing = 0; const samples = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      // Skip a generous band that fully contains the 35°-rotated rectangle bounds.
      if (x > w * .24 && x < w * .66 && y > h * .14 && y < h * .76) continue;
      const i = (y * w + x) * 4;
      const delta = Math.max(Math.abs(base[i] - region[i]), Math.abs(base[i + 1] - region[i + 1]), Math.abs(base[i + 2] - region[i + 2]));
      if (delta > 0) { differing++; if (samples.length < 6) samples.push([x, y, delta]); }
    }
    return differing;
  }, { neutralImage: await (async () => { await set({ ...config }); await render(0); return png(); })(), regionImage: rotatedImage, w: width, h: height });
  assert.equal(outsideDiff, 0, 'the rendered overlay is clipped to the rotated region');

  // Foreground / background / behind-layer positions change the composite order.
  // The artwork is scaled down here so the effect is visible around and between planes.
  const stacked = { ...config, layers: config.layers.map(layer => ({ ...layer, scale: .25, x: 0, y: 0 })) };
  await set(stacked); await render(0);
  const stackedNeutral = await hash();
  const positions = {};
  for (const [label, extra] of [['foreground', {}], ['background', { renderPosition: 'background' }], ['behind', { renderPosition: 'behindLayer', renderBehindLayerId: 'l1' }]]) {
    await set({ ...stacked, atmosphere: [regionDust({ regionRotation: 20, ...extra })] });
    await render(1.5);
    positions[label] = await hash();
    assert.notEqual(positions[label], stackedNeutral, `${label} still renders the effect`);
  }
  assert.notEqual(positions.foreground, positions.background, 'background composites behind the artwork');
  assert.notEqual(positions.foreground, positions.behind, 'behind-layer composites inside the artwork stack');
  assert.notEqual(positions.background, positions.behind, 'behind-layer sits above the background position');
  // Artwork order and Depth Plane data are untouched by the rendering position.
  const routed = await state();
  assert.deepEqual(routed.config.layers.map(layer => layer.order), config.layers.map(layer => layer.order));
  assert.deepEqual(routed.config.layers.map(layer => layer.depth), config.layers.map(layer => layer.depth));
  assert.deepEqual(routed.config.layers.map(layer => [layer.x, layer.y, layer.scale, layer.rotation]), stacked.layers.map(layer => [layer.x, layer.y, layer.scale, layer.rotation]), 'no artwork transform is modified');
  await set({ ...config, atmosphere: [regionDust({ renderPosition: 'behindLayer', renderBehindLayerId: 'missing-layer' })] });
  await render(1.5);
  const fallback = await state();
  assert.equal(fallback.atmosphere.overlays[0].renderPosition, 'foreground', 'a deleted behind-layer reference falls back safely');

  // Phase 2: workspace authoring, timeline integration and persistence.
  const studio = await runtime.browser.newPage({ viewport: { width: 1500, height: 1000 } });
  studio.on('pageerror', e => errors.push(e.message));
  studio.on('dialog', dialog => dialog.accept());
  await studio.goto(runtime.url);
  await studio.waitForFunction(() => window.cameraStudio?.ready);
  const labels = await studio.locator('.workspace-tab').allInnerTexts();
  assert.deepEqual(labels, ['Story', 'Arrange', 'Camera Movements', 'Parallax', 'Atmosphere', 'Timeline', 'Export'], 'Atmosphere sits between Parallax and Timeline');
  await studio.locator('[data-tab="atmosphere"]').click();
  await studio.evaluate(()=>{const d=document.getElementById('applied-atmosphere');if(d)d.open=true;});
  assert.equal(await studio.locator('.atmosphere-pane').isVisible(), true);
  assert.equal(await studio.locator('.atmosphere-category').count(), 4, 'four catalogue categories are shown');
  assert.deepEqual(await studio.locator('.atmosphere-category .parallax-category-name').allInnerTexts(),
    ['ATMOSPHERE & DEPTH', 'LIGHTING', 'PARTICLES', 'WEATHER & ENVIRONMENT'], 'categories appear in the approved order');
  assert.deepEqual(await studio.locator('.atmosphere-category .parallax-category-count').allInnerTexts(),
    ['4', '2', '3', '5'], 'each category shows its effect count');
  await studio.evaluate(() => document.querySelectorAll('.atmosphere-category').forEach(details => { details.open = true; }));
  assert.equal(await studio.locator('[data-atmosphere]').count(), 14, 'all fourteen effects are offered');
  assert.equal(await studio.locator('[data-atmosphere="fog"] b').innerText(), 'Ground Fog', 'catalogue uses the new display names');
  assert.equal(await studio.locator('#atmosphere-inspector').isVisible(), true);

  // Import real artwork, then author every catalogue card once through the UI.
  await studio.locator('[data-tab="arrange"]').click();
  await studio.locator('#asset-files').setInputFiles(resolve('test-images/01-background.png'));
  await studio.waitForFunction(() => window.cameraStudio.getState().config.layers.length === 1);
  await studio.locator('[data-tab="atmosphere"]').click();
  await studio.evaluate(()=>{const d=document.getElementById('applied-atmosphere');if(d)d.open=true;});
  const names = {
    fog: 'Ground Fog', haze: 'Atmospheric Haze', rays: 'Light Rays',
    dust: 'Floating Dust', depthBlur: 'Depth Blur', light: 'Ambient Light', defocus: 'Foreground Defocus',
    leaves: 'Leaves / Petals', foliage: 'Wind / Foliage Motion', clouds: 'Clouds & Sunlight', rain: 'Rain',
    snow: 'Snow / Ash', fireflies: 'Fireflies', waterfall: 'Waterfall Mist / Ripples',
  };
  // Approved Basic / Advanced split; ids are `atmos-<field key>`.
  const basicFields = {
    fog: ['level', 'density', 'opacity', 'speed', 'color'],
    haze: ['intensity', 'depthLimit', 'color'],
    rays: ['angle', 'opacity', 'color'],
    depthBlur: ['focus', 'range', 'strength'],
    defocus: ['strength', 'depthThreshold'],
    light: ['brightness', 'amount', 'color'],
    dust: ['count', 'sizeMin', 'sizeMax', 'opacityMin', 'opacityMax', 'speed', 'color'],
    leaves: ['count', 'sizeMin', 'sizeMax', 'opacityMin', 'opacityMax', 'speed', 'rotationSpeed', 'color'],
    fireflies: ['count', 'size', 'glow', 'opacity', 'speed', 'color'],
    rain: ['count', 'speed', 'opacity', 'droplets', 'color'],
    snow: ['mode', 'count', 'sizeMin', 'sizeMax', 'speed', 'color'],
    foliage: ['direction', 'strength', 'speed', 'gust'],
    clouds: ['driftX', 'driftY', 'period', 'sunDim'],
    waterfall: ['mistSpeed', 'mistOpacity', 'rippleOpacity', 'color'],
  };
  const advancedFields = {
    fog: ['bands', 'coverage', 'softness', 'driftX', 'driftY', 'period'],
    haze: ['feather', 'desaturate', 'brightness'],
    rays: ['originX', 'originY', 'count', 'width', 'rayLength', 'spread', 'vary', 'speed'],
    depthBlur: ['falloff', 'animate', 'focusEnd'],
    defocus: ['softness', 'animate', 'amount'],
    light: ['speed', 'irregular', 'period'],
    dust: ['direction', 'lifetime', 'depthSpread', 'drift', 'regionX', 'regionY', 'regionWidth', 'regionHeight', 'seed'],
    leaves: ['direction', 'lifetime', 'drift', 'depthSpread', 'regionX', 'regionY', 'regionWidth', 'regionHeight', 'texture-layer', 'seed'],
    fireflies: ['lifetime', 'pulse', 'depthSpread'],
    rain: ['angle', 'streakLength', 'streakWidth', 'depthSpread', 'regionX', 'regionY', 'regionWidth', 'regionHeight', 'seed'],
    snow: ['opacityMin', 'opacityMax', 'oscillation', 'rotationSpeed', 'lifetime', 'depthSpread', 'regionX', 'regionY', 'regionWidth', 'regionHeight', 'seed'],
    foliage: ['phase', 'spread', 'movement', 'pivotX', 'pivotY'],
    clouds: ['opacityVariation', 'scaleVariation', 'tileable', 'sunPeriod'],
    waterfall: ['mistCount', 'mistSize', 'mistSoftness', 'softness', 'rippleCount', 'rippleRadius', 'rippleSpeed', 'rippleSpacing', 'regionX', 'regionY', 'regionWidth', 'regionHeight'],
  };
  for (const kind of kinds) {
    await studio.locator(`[data-atmosphere="${kind}"]`).click();
    assert.equal(await studio.locator('#atmosphere-inspector h3').innerText(), names[kind], `${kind} shows its display name`);
    assert.equal(await studio.locator('#atmosphere-inspector .parallax-settings').first().isVisible(), true, `${kind} shows Basic settings immediately`);
    assert.equal(await studio.locator('#atmosphere-inspector .parallax-advanced').count(), 1, `${kind} has an Advanced settings section`);
    assert.equal(await studio.locator('#atmosphere-inspector .parallax-advanced[open]').count(), 0, `${kind} keeps Advanced settings collapsed by default`);
    for (const key of basicFields[kind]) {
      assert.equal(await studio.locator(`#atmosphere-inspector .parallax-settings #atmos-${key}`).count(), 1, `${kind} shows ${key} in Basic settings`);
      assert.equal(await studio.locator(`#atmosphere-inspector .parallax-advanced-body #atmos-${key}`).count(), 0, `${kind} does not duplicate ${key} in Advanced`);
    }
    for (const key of advancedFields[kind]) {
      assert.equal(await studio.locator(`#atmosphere-inspector .parallax-advanced-body #atmos-${key}`).count(), 1, `${kind} keeps ${key} in Advanced settings`);
    }
    if (kind === 'fog') {
      assert.equal(await studio.locator('.number-wrap:has(#atmos-density) .number-step').count(), 2, 'atmosphere fields use the shared stepper');
      assert.equal(await studio.locator('#atmosphere-inspector').evaluate(node => getComputedStyle(node).colorScheme), 'dark', 'atmosphere native controls are dark');
      assert.equal(await studio.locator('#atmos-density').evaluate(node => getComputedStyle(node).appearance), 'textfield', 'native spinners are suppressed');
      const before = Number(await studio.locator('#atmos-density').inputValue());
      await studio.locator('.number-wrap:has(#atmos-density) [data-step=up]').click();
      assert.equal(Number(await studio.locator('#atmos-density').inputValue()), before + 1, 'atmosphere stepper increments');
      await studio.locator('.number-wrap:has(#atmos-density) [data-step=down]').click();
      assert.equal(Number(await studio.locator('#atmos-density').inputValue()), before, 'atmosphere stepper decrements');
    }
    if (kind === 'foliage') {
      assert.notEqual(await studio.locator('#atmos-direction').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(255, 255, 255)', 'atmosphere selects are dark');
    }
    if (['haze', 'light', 'defocus', 'leaves'].includes(kind)) {
      await studio.locator('#atmos-target-mode').selectOption('layers');
      await studio.locator('input[name=atmos-layer]').first().check();
    } else if (['foliage', 'clouds'].includes(kind)) {
      await studio.locator('input[name=atmos-layer]').first().check();
    }
    if (kind === 'fireflies') await studio.locator('#atmos-size').fill('30');
    await studio.locator('#atmosphere-form button[type=submit]').click();
    await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 1);
    const added = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere.at(-1));
    assert.equal(added.kind, kind, `${kind} authors through the inspector`);
    assert.ok(added.duration > 0);
    if (['haze', 'light', 'defocus', 'leaves'].includes(kind)) {
      assert.equal(added.target, 'layers', `${kind} can target selected layers`);
      assert.ok(added.layerIds?.length > 0, `${kind} keeps the selected layer`);
    }
    if (kind === 'fireflies') assert.equal(added.size, 30, 'firefly glow size is saved and not clamped away');
    const item = studio.locator('#atmosphere-effects-list .parallax-item').filter({ hasText: names[kind] }).last();
    await item.locator('[data-atmos-delete]').click();
    await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 0);
  }

  // Advanced values survive editing even when the user never opens Advanced settings.
  await studio.locator('[data-atmosphere="fog"]').click();
  await studio.locator('#atmosphere-inspector .parallax-advanced summary').click();
  await studio.locator('#atmos-bands').fill('3');
  await studio.locator('#atmosphere-form button[type=submit]').click();
  await studio.waitForFunction(() => window.cameraStudio.getState().config.atmosphere?.length === 1);
  let advancedFog = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere[0]);
  assert.equal(advancedFog.bands, 3, 'advanced values are saved');
  await studio.locator('[data-atmos-edit]').first().click();
  assert.equal(await studio.locator('#atmosphere-inspector .parallax-advanced[open]').count(), 0, 'advanced is collapsed when reopening an effect');
  assert.equal(Number(await studio.locator('#atmos-bands').inputValue()), 3, 'the saved advanced value is restored');
  await studio.locator('#atmos-duration').fill('2.5');
  await studio.locator('#atmosphere-form button[type=submit]').click();
  await studio.waitForFunction(() => window.cameraStudio.getState().config.atmosphere?.[0]?.duration === 2.5);
  advancedFog = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere[0]);
  assert.equal(advancedFog.bands, 3, 'updating without opening Advanced settings preserves the value');
  await studio.locator('[data-atmos-delete]').first().click();
  await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 0);

  await studio.locator('[data-atmosphere="fog"]').click();
  await studio.locator('#atmos-start').fill('0');
  await studio.locator('#atmos-duration').fill('2');
  await studio.locator('#atmosphere-form button[type=submit]').click();
  await studio.waitForFunction(() => window.cameraStudio.getState().config.atmosphere?.length === 1);
  assert.match(await studio.locator('#atmosphere-effects-list').innerText(), /Ground Fog/);
  let current = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere[0]);
  assert.equal(current.kind, 'fog'); assert.equal(current.duration, 2); assert.ok(current.density > 0);

  await studio.locator('[data-tab="effects"]').click();
  assert.equal(await studio.locator('.timeline-row[data-atmos]').count(), 1, 'atmosphere appears in the main timeline');
  assert.equal(await studio.locator('.timeline-group-label').first().innerText(), 'ATMOSPHERE & DEPTH');
  const row = studio.locator('.timeline-row[data-atmos]').first();
  const lane = await row.locator('.timeline-lane').boundingBox(), bar = await row.locator('.timeline-bar').boundingBox();
  assert.ok(Math.abs(bar.width / lane.width - 2 / 30) < .01, 'clip width represents duration');
  await row.locator('[name=start]').fill('1'); await row.locator('[name=end]').fill('3');
  await row.getByRole('button', { name: 'Apply timing' }).click();
  await studio.waitForFunction(() => window.cameraStudio.getState().config.atmosphere[0].start === 1);
  current = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere[0]);
  assert.equal(current.duration, 2, 'timeline retime preserves the effect configuration');
  await row.locator('.timeline-bar').click();
  await studio.waitForFunction(() => document.querySelector('#timeline-clock').textContent.startsWith('1.00s'));

  await row.getByRole('button', { name: 'Edit' }).click();
  await studio.waitForFunction(() => document.querySelector('#app').dataset.workspace === 'atmosphere');
  assert.match(await studio.locator('#atmosphere-inspector h3').innerText(), /Ground Fog/);
  assert.match(await studio.locator('#atmosphere-effects-list .parallax-item.selected').innerText(), /Ground Fog/);

  await studio.locator('#atmosphere-add-another').click();
  await studio.locator('[data-atmosphere="dust"]').click();
  await studio.locator('#atmos-start').fill('3');
  await studio.locator('#atmos-duration').fill('2');
  await studio.locator('#atmosphere-form button[type=submit]').click();
  await studio.waitForFunction(() => window.cameraStudio.getState().config.atmosphere?.length === 2);
  await studio.locator('#save').click();
  await studio.waitForFunction(() => document.querySelector('#save-status').textContent === 'Saved locally');
  await studio.reload();
  await studio.waitForFunction(() => window.cameraStudio?.ready);
  await studio.locator('[data-tab="atmosphere"]').click();
  await studio.evaluate(()=>{const d=document.getElementById('applied-atmosphere');if(d)d.open=true;});
  await studio.waitForFunction(() => /No atmosphere effects yet|Floating Dust/.test(document.querySelector('#atmosphere-effects-list').innerText));
  const saved = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere ?? []);
  assert.equal(saved.length, 2, 'atmosphere survives save and reload');
  assert.deepEqual(saved.map(e => e.kind).sort(), ['dust', 'fog']);
  assert.equal(await studio.locator('#timeline-panel').isVisible(), false, 'timeline stays hidden in the atmosphere tab');

  await studio.locator('[data-tab="effects"]').click();
  assert.equal(await studio.locator('.timeline-row[data-atmos]').count(), 2);
  await studio.locator('.timeline-row[data-atmos] [data-atmos-delete]').first().click();
  await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 1);
  await studio.locator('[data-tab="atmosphere"]').click();
  await studio.evaluate(()=>{const d=document.getElementById('applied-atmosphere');if(d)d.open=true;});
  await studio.locator('[data-atmos-delete]').first().click();
  await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 0);
  await studio.locator('[data-tab="effects"]').click();
  assert.match(await studio.locator('#effects-list').innerText(), /No movements yet/);

  // Phase 3: the reusable Region Selector and its effect import workflow.
  await studio.locator('[data-tab="atmosphere"]').click();
  assert.equal(await studio.locator('#atmosphere-region').isVisible(), true, 'the Region Selector panel sits in the Atmosphere sidebar');
  assert.equal(await studio.locator('#atmosphere-region-status').innerText(), 'No region selected.');
  const selectedRegion = () => studio.evaluate(() => window.cameraStudio.regionSelector.region());
  const openCatalogue = () => studio.evaluate(() => document.querySelectorAll('.atmosphere-category').forEach(details => { details.open = true; }));
  const overlayHidden = () => studio.evaluate(() => window.cameraStudio.regionSelector.isActive() === false);
  async function paintedBounds(selector) {
    // The overlay replaces the SVG handles in an animation frame. Read the
    // current node and its bounds together after the scheduled redraw.
    const bounds = await studio.evaluate(selector => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        resolve(document.querySelector(selector)?.getBoundingClientRect().toJSON());
      }));
    }), selector);
    assert.ok(bounds?.width > 0 && bounds.height > 0, `Region overlay control is visible: ${selector}`);
    return bounds;
  }

  // The guide must never be part of the rendered frame or an export capture.
  const beforeOverlay = await studio.evaluate(() => window.cameraStudio.capture().png);
  await studio.locator('#atmosphere-region-toggle').click();
  assert.equal(await studio.locator('#atmosphere-region-overlay').isVisible(), true, 'activating the tool shows the preview guide');
  assert.equal(await studio.locator('#atmosphere-inspector h3').innerText(), 'Region Transform', 'the inspector swaps to the region card');
  assert.equal(await studio.locator('#atmos-use-region').count(), 0, 'no effect form is shown while selecting');
  const afterOverlay = await studio.evaluate(() => window.cameraStudio.capture().png);
  assert.equal(beforeOverlay, afterOverlay, 'the selection guide is not drawn into the engine canvas');

  // Draw a region by dragging over the composition.
  const box = await paintedBounds('#atmosphere-region-overlay');
  const drag = async (x0, y0, x1, y1) => {
    await studio.mouse.move(x0, y0); await studio.mouse.down();
    await studio.mouse.move(x1, y1, { steps: 6 }); await studio.mouse.up();
  };
  await drag(box.x + box.width * 0.2, box.y + box.height * 0.25, box.x + box.width * 0.7, box.y + box.height * 0.6);
  const drawn = await selectedRegion();
  assert.ok(drawn, 'dragging creates a region');
  assert.ok(Math.abs(drawn.x - 0.2) < 0.03 && Math.abs(drawn.y - 0.25) < 0.03, 'the drawn position matches the drag');
  assert.ok(Math.abs(drawn.width - 0.5) < 0.03 && Math.abs(drawn.height - 0.35) < 0.03, 'the drawn size matches the drag');
  assert.equal(drawn.rotation, 0, 'a new region starts unrotated');
  assert.match(await studio.locator('#atmosphere-region-status').innerText(), /Selected · 50% × 35%/);
  assert.ok(Math.abs(Number(await studio.locator('#region-x').inputValue()) - 20) < 1, 'the inspector shows the drawn X');
  assert.ok(Math.abs(Number(await studio.locator('#region-width').inputValue()) - 50) < 1, 'the inspector shows the drawn width');

  // Numeric editing stays in sync with the preview overlay.
  await studio.locator('#region-rotation').fill('15');
  await studio.evaluate(() => document.getElementById('region-rotation').dispatchEvent(new Event('input', { bubbles: true })));
  assert.equal((await selectedRegion()).rotation, 15, 'numeric rotation edits the selection');
  assert.match(await studio.locator('#atmosphere-region-status').innerText(), /15°/, 'the sidebar summary follows the rotation');
  assert.match(await studio.locator('.region-rotation-label').textContent(), /15/, 'the overlay shows the rotation');

  // Moving and resizing through the preview keeps numeric fields in sync.
  const rotated = await selectedRegion();
  await drag(box.x + box.width * 0.45, box.y + box.height * 0.42, box.x + box.width * 0.5, box.y + box.height * 0.47);
  const moved = await selectedRegion();
  assert.ok(Math.abs(moved.width - rotated.width) < 1e-6 && Math.abs(moved.rotation - rotated.rotation) < 1e-6, 'moving preserves size and rotation');
  assert.ok(moved.x > rotated.x, 'dragging inside the region moves it');
  // Resize from the real rotated corner handle, not from a fixed frame position.
  const corner = await paintedBounds('.region-handle[data-handle="2"]');
  await drag(corner.x + corner.width / 2, corner.y + corner.height / 2,
    corner.x + corner.width / 2 + 90, corner.y + corner.height / 2 + 40);
  const resized = await selectedRegion();

  // Every one of the eight handles resizes its own edge and nothing else.
  const resetRegion = () => studio.evaluate(() => window.cameraStudio.regionSelector.setRegion({ x: .3, y: .3, width: .35, height: .35, rotation: 0 }));
  // Handle order matches the selector: nw, ne, se, sw corners, then n, e, s, w edges.
  const handleDelta = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [1, 0], [0, 1], [-1, 0]];
  for (const [index, [dx, dy]] of handleDelta.entries()) {
    await resetRegion();
    const before = await selectedRegion();
    const handle = await paintedBounds(`.region-handle[data-handle="${index}"]`);
    const push = 34;
    await drag(handle.x + handle.width / 2, handle.y + handle.height / 2,
      handle.x + handle.width / 2 + dx * push, handle.y + handle.height / 2 + dy * push);
    const after = await selectedRegion();
    if (dx) assert.ok(after.width > before.width + 0.005, `handle ${index} resizes the width`);
    else assert.ok(Math.abs(after.width - before.width) < 1e-9, `side handle ${index} leaves the width alone`);
    if (dy) assert.ok(after.height > before.height + 0.005, `handle ${index} resizes the height`);
    else assert.ok(Math.abs(after.height - before.height) < 1e-9, `side handle ${index} leaves the height alone`);
    assert.ok(Math.abs(after.rotation - before.rotation) < 1e-9, `handle ${index} never rotates`);
    assert.ok(after.x >= 0 && after.y >= 0 && after.x + after.width <= 1.0001 && after.y + after.height <= 1.0001, `handle ${index} keeps the region inside the composition`);
  }
  assert.ok(resized.width > moved.width && resized.height > moved.height, 'dragging a corner handle resizes the region');

  // The rotation handle turns the selection about its own centre.
  await resetRegion();
  const grip = await paintedBounds('.region-rotation-handle');
  await drag(grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 70, grip.y + grip.height / 2);
  const turned = await selectedRegion();
  assert.ok(Math.abs(turned.rotation) > 2, 'dragging the rotation handle rotates the region');
  assert.ok(Math.abs(turned.width - .35) < 1e-6 && Math.abs(turned.height - .35) < 1e-6, 'rotating preserves the dimensions');
  assert.ok(Math.abs(turned.x + turned.width / 2 - .475) < 1e-6, 'rotation keeps the centre fixed');

  // Resizing a rotated region works in the region's own axes.
  await studio.evaluate(() => window.cameraStudio.regionSelector.setRegion({ x: .32, y: .32, width: .3, height: .3, rotation: 30 }));
  const rotatedBefore = await selectedRegion();
  const eastHandle = await paintedBounds('.region-handle[data-handle="5"]');
  const outward = { x: Math.cos(rotatedBefore.rotation * Math.PI / 180), y: Math.sin(rotatedBefore.rotation * Math.PI / 180) };
  await drag(eastHandle.x + eastHandle.width / 2, eastHandle.y + eastHandle.height / 2,
    eastHandle.x + eastHandle.width / 2 + outward.x * 60, eastHandle.y + eastHandle.height / 2 + outward.y * 60);
  const rotatedAfter = await selectedRegion();
  assert.ok(rotatedAfter.width > rotatedBefore.width + .01, 'the east handle widens a rotated region');
  assert.ok(Math.abs(rotatedAfter.height - rotatedBefore.height) < 1e-6, 'widening a rotated region keeps its height');
  assert.ok(Math.abs(rotatedAfter.rotation - 30) < 1e-6, 'resizing never changes the rotation');
  assert.ok(rotatedAfter.x >= 0 && rotatedAfter.y >= 0 && rotatedAfter.width <= 1 && rotatedAfter.height <= 1, 'the rotated resize stays inside the composition');

  // Escape cancels an unfinished gesture instead of committing it.
  const escapeStart = await selectedRegion();
  const dragBox = await paintedBounds('#atmosphere-region-overlay');
  await studio.mouse.move(dragBox.x + dragBox.width * .4, dragBox.y + dragBox.height * .4);
  await studio.mouse.down();
  await studio.mouse.move(dragBox.x + dragBox.width * .6, dragBox.y + dragBox.height * .6, { steps: 4 });
  await studio.keyboard.press('Escape');
  await studio.mouse.up();
  assert.deepEqual(await selectedRegion(), escapeStart, 'Escape restores the region after an unfinished drag');

  // Restore the drawn selection so the import checks below use it.
  await studio.evaluate(() => window.cameraStudio.regionSelector.setRegion({ x: .2, y: .25, width: .5, height: .35, rotation: 15 }));

  // Done keeps the selection; the tool leaves the canvas alone.
  await studio.locator('#region-done').click();
  assert.equal(await studio.locator('#atmosphere-region-overlay').isVisible(), false, 'Done hides the guide');
  assert.match(await studio.locator('#atmosphere-region-status').innerText(), /Selected ·/, 'Done retains the reusable selection');

  // Only the six region effects offer the import control.
  const regionKinds = ['dust', 'leaves', 'fireflies', 'rain', 'snow', 'waterfall'];
  const plainKinds = ['fog', 'haze', 'rays', 'depthBlur', 'defocus', 'light', 'foliage', 'clouds'];
  for (const kind of plainKinds) {
    await openCatalogue();
    await studio.locator(`[data-atmosphere="${kind}"]`).click();
    assert.equal(await studio.locator('#atmosphere-inspector #atmos-use-region').count(), 0, `${kind} does not offer Use Selected Region`);
    assert.equal(await studio.locator('#atmosphere-inspector #atmos-render-position').count(), 0, `${kind} has no rendering position controls`);
    assert.equal(await studio.locator('#atmosphere-inspector').innerText().then(t => /Region placement/i.test(t)), false, `${kind} has no region placement section`);
  }

  await openCatalogue();
  await studio.locator('[data-atmosphere="dust"]').click();
  assert.equal(await studio.locator('#atmosphere-inspector').innerText().then(t => /Region placement/i.test(t)), true, 'Floating Dust offers a region placement section');
  assert.equal(await studio.locator('#atmos-use-region').isEnabled(), true, 'Use Selected Region is enabled once a region exists');
  const countBefore = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere?.length ?? 0);
  await studio.locator('#atmos-count').fill('9');
  await studio.locator('#atmos-use-region').click();
  assert.equal(await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere?.length ?? 0), countBefore, 'importing a region never saves the effect');
  assert.ok(Math.abs(Number(await studio.locator('#atmos-regionX').inputValue()) / 100 - 0.2) < 0.001, 'X is normalized into the draft');
  assert.ok(Math.abs(Number(await studio.locator('#atmos-regionWidth').inputValue()) / 100 - 0.5) < 0.001, 'width is normalized into the draft');
  assert.equal(await studio.locator('#atmos-regionRotation').inputValue(), '15', 'rotation is copied in degrees');
  assert.equal(await studio.locator('#atmos-count').inputValue(), '9', 'importing keeps other unsaved settings intact');
  assert.match(await studio.locator('#atmos-region-summary').innerText(), /Current effect region ·/);

  // Rendering position controls, then commit the effect.
  await studio.evaluate(() => { const d = document.querySelector('#atmosphere-inspector .parallax-advanced'); if (d) d.open = true; });
  assert.equal(await studio.locator('#atmosphere-inspector .parallax-advanced-body #atmos-regionRotation').count(), 1, 'region rotation lives in Advanced settings');
  assert.equal(await studio.locator('#atmos-render-behind-field').isVisible(), false, 'the Draw Behind picker is hidden for the foreground default');
  await studio.locator('#atmos-render-position').selectOption('behindLayer');
  assert.equal(await studio.locator('#atmos-render-behind-field').isVisible(), true, 'choosing Behind an artwork layer reveals the picker');
  await studio.locator('#atmosphere-form button[type=submit]').click();
  await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 1);
  const committed = (await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere ?? []))[0];
  assert.equal(committed.kind, 'dust');
  assert.ok(Math.abs(committed.regionRotation - 15) < 1e-9, 'the imported rotation is saved');
  assert.ok(Math.abs(committed.regionX - 0.2) < 0.002, 'the imported position is saved');
  assert.equal(committed.renderPosition, 'behindLayer', 'the rendering position is saved');
  assert.ok(committed.renderBehindLayerId, 'a behind-layer render position keeps its layer id');

  // The reusable selection survives effect edits and is independent per effect.
  await studio.locator('#atmosphere-add-another').click();
  assert.match(await studio.locator('#atmosphere-region-status').innerText(), /Selected ·/, 'the selection survives switching effects');
  await openCatalogue();
  await studio.locator('[data-atmosphere="rain"]').click();
  await studio.locator('#atmos-use-region').click();
  await studio.locator('#atmosphere-form button[type=submit]').click();
  await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 2);
  const copied = (await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere ?? [])).find(effect => effect.kind === 'rain');
  assert.ok(Math.abs(copied.regionX - 0.2) < 0.002, 'one region can be imported into several effects');

  // One selection per scene: it must never leak into another scene.
  await studio.locator('[data-tab="story"]').click();
  await studio.locator('#add-scene').click();
  await studio.waitForFunction(() => window.cameraStudio.getState().config.layers.length === 0);
  await studio.locator('[data-tab="atmosphere"]').click();
  assert.equal(await studio.locator('#atmosphere-region-status').innerText(), 'No region selected.', 'a new scene starts without another scene’s selection');
  await studio.locator('#atmosphere-region-toggle').click();
  assert.equal(await studio.locator('#atmosphere-region-status').innerText(), 'No region selected.');
  assert.equal(await studio.locator('.region-outline').count(), 0, 'no selection is drawn from another scene');
  await studio.locator('#atmosphere-region-toggle').click();
  await studio.locator('[data-tab="story"]').click();
  await studio.locator('#scene-list .scene-item').first().click();
  await studio.waitForFunction(() => window.cameraStudio.getState().config.layers.length === 1);
  await studio.locator('[data-tab="atmosphere"]').click();
  assert.match(await studio.locator('#atmosphere-region-status').innerText(), /Selected ·/, 'returning to the original scene restores its selection');

  // Background rendering position routes behind the artwork.
  await openCatalogue();
  await studio.locator('[data-atmosphere="snow"]').click();
  assert.equal(await studio.locator('#atmosphere-inspector h3').innerText(), 'Snow / Ash', 'the catalogue starts a fresh Snow effect');
  await studio.evaluate(() => { const d = document.querySelector('#atmosphere-inspector .parallax-advanced'); if (d) d.open = true; });
  await studio.locator('#atmos-render-position').selectOption('background');
  await studio.locator('#atmosphere-form button[type=submit]').click();
  await studio.waitForFunction(() => (window.cameraStudio.getState().config.atmosphere ?? []).length === 3);
  const background = (await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere ?? [])).find(effect => effect.kind === 'snow');
  assert.equal(background.renderPosition, 'background');
  const layerCount = await studio.evaluate(() => window.cameraStudio.getState().config.layers.length);
  assert.equal(layerCount, 1, 'no synthetic layer is added to the scene');

  // Clearing the selection disables the import button again.
  await studio.locator('#atmosphere-region-toggle').click();
  await studio.locator('#region-clear').click();
  assert.match(await studio.locator('#atmosphere-region-status').innerText(), /No region selected/, 'Clear Selection removes the selection');
  await studio.locator('#region-done').click();
  await openCatalogue();
  await studio.locator('[data-atmosphere="dust"]').click();
  assert.equal(await studio.locator('#atmosphere-region-status').innerText(), 'No region selected.');
  assert.equal(await studio.locator('#atmos-use-region').isEnabled(), false, 'Use Selected Region is disabled without a selection');
  assert.equal(await studio.locator('#atmos-region-hint').isVisible(), true, 'the inspector explains that a region is needed');

  // The Region Transform card fits the narrow right-hand inspector.
  await studio.setViewportSize({ width: 1180, height: 900 });
  await studio.locator('#atmosphere-region-toggle').click();
  assert.equal(await studio.locator('#atmosphere-inspector h3').innerText(), 'Region Transform');
  assert.equal(await studio.locator('#region-x, #region-y, #region-width, #region-height, #region-rotation').count(), 5, 'all five numeric fields stay available');
  const inspectorOverflow = await studio.locator('#atmosphere-inspector').evaluate(node => node.scrollWidth - node.clientWidth);
  assert.ok(inspectorOverflow <= 1, `the region card fits the inspector (${inspectorOverflow}px overflow)`);
  await studio.locator('#atmosphere-region-toggle').click();
  await studio.setViewportSize({ width: 1500, height: 1000 });

  // Saved region geometry, rotation and rendering position survive a reload.
  await studio.locator('#save').click();
  await studio.waitForFunction(() => document.querySelector('#save-status').textContent === 'Saved locally');
  await studio.reload();
  await studio.waitForFunction(() => window.cameraStudio?.ready);
  await studio.locator('[data-tab="atmosphere"]').click();
  const reloaded = await studio.evaluate(() => window.cameraStudio.getState().config.atmosphere ?? []);
  const savedDust = reloaded.find(effect => effect.kind === 'dust');
  const savedSnow = reloaded.find(effect => effect.kind === 'snow');
  assert.ok(Math.abs(savedDust.regionX - .2) < .002 && Math.abs(savedDust.regionWidth - .5) < .002, 'the saved region geometry survives a reload');
  assert.equal(savedDust.regionRotation, 15, 'the saved rotation survives a reload');
  assert.equal(savedDust.renderPosition, 'behindLayer', 'the saved rendering position survives a reload');
  assert.ok(savedDust.renderBehindLayerId, 'the saved behind-layer reference survives a reload');
  assert.equal(savedSnow.renderPosition, 'background', 'a second effect keeps its own rendering position');
  assert.equal(await studio.locator('#atmosphere-region-status').innerText(), 'No region selected.', 'the reusable selection is session state, not project data');

  // Leaving the workspace deactivates the tool and hides the guide.
  await studio.locator('#atmosphere-region-toggle').click();
  assert.equal(await studio.locator('#atmosphere-region-overlay').isVisible(), true);
  await studio.locator('[data-tab="arrange"]').click();
  assert.equal(await studio.evaluate(() => window.cameraStudio.regionSelector.isActive()), false, 'the tool cannot stay active outside Atmosphere');
  assert.equal(await studio.locator('#atmosphere-region-overlay').isVisible(), false, 'no invisible overlay is left behind');
  assert.equal(await overlayHidden(), true);

  await studio.close();

  assert.deepEqual(errors, []);
  console.log('atmosphere browser checks passed');
} finally {
  await runtime.close();
}
