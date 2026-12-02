import { readFile } from 'node:fs/promises';
import { effectTrack } from '../../src/camera/animation.ts';
import { createScene } from '../../src/studio/project.ts';

// An older 24 FPS project with frame-independent camera and layer keyframes.
// Embed the checked-in artwork so the same fixture can be imported through the UI.
export async function animatedProject() {
  const first = createScene('Animated forest', 5, 1920, 1080, 24);
  first.id = 'animated-forest';
  const artwork = ['01-background.png', '02-layer 1.png', '03-layer 2.png', '04-layer 3.png'];
  first.layers = await Promise.all(artwork.map(async (file, index) => ({
    id: `animation-art-${index}`,
    name: file,
    asset: 'data:image/png;base64,' +
      (await readFile(new URL('../../test-images/' + file, import.meta.url))).toString('base64'),
    depth: [0, 1 / 2, 2 / 3, 3 / 4][index],
    order: index,
    x: 0,
    y: 0,
    scale: 1.408657373440939,
    rotation: 0,
    opacity: 1,
    visible: true,
  })));
  const track = (scene, id, target, property, from, to, duration = 3, easing = 'linear') =>
    effectTrack({ id, target, property, start: 0, duration, from, to, easing, intensity: 1 }, scene);
  const layer = index => `layer:${first.layers[index].id}`;
  const layerMotion = track(first, 'layer-motion', layer(1), 'x', 0, 140, 2);
  layerMotion.keyframes.splice(1, 0, {
    id: 'layer-motion-midpoint', timeSeconds: 1, value: 80, easing: 'ease_out',
  });
  first.animationTracks = [
    track(first, 'camera-dolly', 'camera', 'dolly', 1, 1.25, 3, 'ease_in_out'),
    track(first, 'camera-pan', 'camera', 'x', 0, 160),
    layerMotion,
    track(first, 'layer-rotation', layer(3), 'rotation', 0, 8),
    track(first, 'layer-opacity', layer(3), 'opacity', 1, .15),
    track(first, 'layer-vertical', layer(0), 'y', 0, -25),
    track(first, 'layer-zoom', layer(2), 'zoom', 1, 1.35, 3, 'ease_out'),
  ];
  first.atmosphere = [{
    id: 'export-region-dust', kind: 'dust', enabled: true, loop: true, start: 0, duration: 5,
    blend: 'screen', opacity: .9, seed: 7, depth: 2, count: 120, sizeMin: 14, sizeMax: 28,
    opacityMin: .5, opacityMax: .8, color: '#ffffff', speed: 12, depthSpread: .4,
    regionX: .34, regionY: .3, regionWidth: .36, regionHeight: .42,
    regionRotation: 24, renderPosition: 'foreground',
  }];

  const second = createScene('Independent second scene', 2, 1920, 1080, 24);
  second.id = 'independent-second';
  second.layers = structuredClone(first.layers);
  second.layers[0].x = -300;
  second.layers[0].scale *= .75;
  second.animationTracks = [
    track(second, 'second-pan', 'camera', 'x', 0, -180, 2),
    track(second, 'second-fade', layer(3), 'opacity', .2, 1, 1),
  ];
  return {
    schemaVersion: 1,
    id: 'animation-export-fixture',
    title: 'Animation export proof',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    settings: { width: first.width, height: first.height, fps: first.fps },
    scenes: [first, second],
  };
}
