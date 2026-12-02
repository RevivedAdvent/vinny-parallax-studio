import test from 'node:test';
import assert from 'node:assert/strict';
import { createScene } from '../src/studio/project.ts';
import { validateScene } from '../src/camera/validate.ts';
import {
  atmosphereDefaults, evaluateAtmosphere, regionCompatibleKinds, supportsRegionSelector,
} from '../src/camera/atmosphere.ts';
import {
  effectRegion, effectRegionFrame, fitRegionToFrame, frameRegionGeometry, MIN_REGION_SIZE,
  normalizeRotation, regionContainsPoint, regionCorners, regionFrame, regionFrameToLocal, regionLocalToFrame,
  regionRotatedBounds,
} from '../src/camera/atmosphere-region.ts';

const W = 400, H = 200;

const insideRotated = (frame, point, slack = 1e-6) => {
  const local = regionFrameToLocal(frame, point);
  return Math.abs(local.x) <= frame.halfWidth + slack && Math.abs(local.y) <= frame.halfHeight + slack;
};

const scene = () => {
  const created = createScene('Region', 10, W, H, 24);
  created.layers = [
    { id: 'far', name: 'Far', asset: '/art.png', depth: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
    { id: 'near', name: 'Near', asset: '/art.png', depth: 1, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
  ];
  return created;
};
const authored = (kind, extra = {}) => {
  const target = scene();
  target.atmosphere = [{ id: `effect-${kind}`, kind, start: 0, duration: 4, ...extra }];
  return validateScene(target);
};
const overlays = (kind, seconds = 1.5, extra = {}) => evaluateAtmosphere(authored(kind, extra), seconds, 1).overlays;

test('exactly six effects are region-compatible and only they get region defaults', () => {
  assert.deepEqual([...regionCompatibleKinds].sort(), ['dust', 'fireflies', 'leaves', 'rain', 'snow', 'waterfall']);
  for (const kind of ['fog', 'haze', 'rays', 'depthBlur', 'defocus', 'light', 'foliage', 'clouds']) {
    assert.equal(supportsRegionSelector(kind), false, `${kind} stays out of the selector`);
    const defaults = atmosphereDefaults(kind);
    assert.equal(defaults.regionRotation, undefined, `${kind} gains no region rotation`);
    assert.equal(defaults.renderPosition, undefined, `${kind} gains no rendering position`);
  }
  for (const kind of regionCompatibleKinds) {
    const defaults = atmosphereDefaults(kind);
    assert.equal(defaults.regionRotation, 0);
    assert.equal(defaults.renderPosition, 'foreground');
  }
});

test('rotation is clockwise around the rectangle centre and zero rotation is unchanged geometry', () => {
  const flat = regionFrame({ x: .25, y: .5, width: .5, height: .25, rotation: 0 }, W, H);
  assert.equal(flat.cx, 200);
  assert.equal(flat.cy, 125);
  const corners = regionCorners(flat);
  assert.deepEqual(corners[0], { x: 100, y: 100 });
  assert.deepEqual(corners[2], { x: 300, y: 150 });

  // A quarter turn maps the local +x axis onto the frame +y axis (clockwise).
  const turned = regionFrame({ x: .25, y: .5, width: .5, height: .25, rotation: 90 }, W, H);
  const mapped = regionLocalToFrame(turned, { x: 10, y: 0 });
  assert.ok(Math.abs(mapped.x - turned.cx) < 1e-9 && Math.abs(mapped.y - (turned.cy + 10)) < 1e-9);

  const local = regionFrameToLocal(turned, mapped);
  assert.ok(Math.abs(local.x - 10) < 1e-9 && Math.abs(local.y) < 1e-9, 'frame → local inverts local → frame');

  // Rotation never moves the centre.
  assert.equal(turned.cx, flat.cx);
  assert.equal(turned.cy, flat.cy);
  assert.deepEqual(regionRotatedBounds(flat), { x: 100, y: 100, width: 200, height: 50 });
});

test('hit testing follows the rotated rectangle, not its bounding box', () => {
  const frame = regionFrame({ x: .25, y: .25, width: .5, height: .5, rotation: 30 }, W, H);
  const bounds = regionRotatedBounds(frame);
  const cornerOfBounds = { x: bounds.x + 2, y: bounds.y + 2 };
  assert.equal(regionContainsPoint(frame, { x: frame.cx, y: frame.cy }), true);
  assert.equal(regionContainsPoint(frame, cornerOfBounds), false, 'the bounding box corner is outside the rotated rect');
});

test('rotated geometry stays inside the composition at every rotation', () => {
  for (const rotation of [0, 15, 30, 45, 90, 135, 180, -45]) {
    const fitted = fitRegionToFrame({ x: .1, y: .1, width: .9, height: .9, rotation }, W, H);
    assert.ok(fitted.width >= MIN_REGION_SIZE && fitted.height >= MIN_REGION_SIZE);
    assert.ok(fitted.x >= -1e-9 && fitted.y >= -1e-9);
    assert.ok(fitted.x + fitted.width <= 1 + 1e-9);
    assert.ok(fitted.y + fitted.height <= 1 + 1e-9);
    const bounds = regionRotatedBounds(regionFrame(fitted, W, H));
    assert.ok(bounds.x >= -1e-6 && bounds.y >= -1e-6, `${rotation}° stays inside horizontally`);
    assert.ok(bounds.x + bounds.width <= W + 1e-6 && bounds.y + bounds.height <= H + 1e-6, `${rotation}° stays inside vertically`);
  }
  const tiny = fitRegionToFrame({ x: .5, y: .5, width: 0, height: 0, rotation: 0 }, W, H);
  assert.ok(tiny.width >= MIN_REGION_SIZE && tiny.height >= MIN_REGION_SIZE, 'minimum size is enforced');
  assert.equal(Math.abs(normalizeRotation(540)), 180);
  assert.equal(Math.abs(normalizeRotation(-540)), 180);
  assert.equal(normalizeRotation(370), 10);
});

test('frameRegionGeometry is the inverse of regionFrame', () => {
  const geometry = { x: .2, y: .3, width: .4, height: .3, rotation: -25 };
  const round = frameRegionGeometry(regionFrame(geometry, W, H));
  for (const key of ['x', 'y', 'width', 'height', 'rotation']) {
    assert.ok(Math.abs(round[key] - geometry[key]) < 1e-9, `${key} round-trips`);
  }
});

test('validation preserves region data and repairs the new optional fields', () => {
  const legacy = validateScene({
    ...scene(),
    atmosphere: [{ id: 'dust', kind: 'dust', start: 0, duration: 4, regionX: .1, regionY: .2, regionWidth: .6, regionHeight: .35 }],
  });
  const effect = legacy.atmosphere[0];
  assert.equal(effect.regionX, .1);
  assert.equal(effect.regionY, .2);
  assert.equal(effect.regionWidth, .6);
  assert.equal(effect.regionHeight, .35);
  assert.equal(effect.regionRotation, 0, 'missing rotation defaults to zero');
  assert.equal(effect.renderPosition, 'foreground', 'missing rendering position keeps the old overlay behaviour');
  assert.equal(effect.renderBehindLayerId, undefined);

  const rotated = validateScene({
    ...scene(),
    atmosphere: [{ id: 'rain', kind: 'rain', start: 0, duration: 4, regionRotation: 400 }],
  });
  assert.equal(Math.abs(rotated.atmosphere[0].regionRotation), 180, 'out-of-range rotation is clamped, not dropped');

  const broken = validateScene({
    ...scene(),
    atmosphere: [{ id: 'snow', kind: 'snow', start: 0, duration: 4, regionRotation: 'sideways' }],
  });
  assert.equal(broken.atmosphere.length, 1, 'a malformed rotation never drops the effect');
  assert.equal(broken.atmosphere[0].regionRotation, 0);

  const behind = validateScene({
    ...scene(),
    atmosphere: [{ id: 'snow', kind: 'snow', start: 0, duration: 4, renderPosition: 'behindLayer', renderBehindLayerId: 'near' }],
  });
  assert.equal(behind.atmosphere[0].renderPosition, 'behindLayer');
  assert.equal(behind.atmosphere[0].renderBehindLayerId, 'near');

  const dangling = validateScene({
    ...scene(),
    atmosphere: [{ id: 'snow', kind: 'snow', start: 0, duration: 4, renderPosition: 'behindLayer', renderBehindLayerId: 'deleted' }],
  });
  assert.equal(dangling.atmosphere[0].renderPosition, 'foreground', 'a deleted layer falls back safely');
  assert.equal(dangling.atmosphere[0].renderBehindLayerId, undefined, 'the invalid reference is cleared');

  const fog = validateScene({
    ...scene(),
    atmosphere: [{ id: 'fog', kind: 'fog', start: 0, duration: 4, renderPosition: 'background', regionRotation: 45 }],
  });
  assert.equal(fog.atmosphere[0].renderPosition, undefined, 'non-region effects gain no rendering position');
  assert.equal(fog.atmosphere[0].regionRotation, undefined, 'non-region effects gain no rotation');
});

test('every region effect keeps its particles inside the rotated region, with zero rotation unchanged', () => {
  for (const kind of ['dust', 'leaves', 'fireflies', 'rain', 'snow']) {
    const flat = authored(kind, { count: 40, regionX: .2, regionY: .25, regionWidth: .5, regionHeight: .5 });
    const state = evaluateAtmosphere(flat, 1.5, 1);
    const field = state.overlays.find(overlay => overlay.type === 'particles');
    assert.ok(field, `${kind} emits particles`);
    for (const particle of field.particles) {
      assert.ok(particle.x >= 80 - 1e-6 && particle.x <= 280 + 1e-6, `${kind} stays in the unrotated region horizontally`);
      assert.ok(particle.y >= 50 - 1e-6 && particle.y <= 150 + 1e-6, `${kind} stays in the unrotated region vertically`);
    }

    const turned = authored(kind, {
      count: 40, regionX: .2, regionY: .25, regionWidth: .5, regionHeight: .5, regionRotation: 33,
    });
    const frame = effectRegionFrame(turned, turned.atmosphere[0]);
    const rotatedField = evaluateAtmosphere(turned, 1.5, 1).overlays.find(overlay => overlay.type === 'particles');
    for (const particle of rotatedField.particles) {
      assert.ok(insideRotated(frame, particle), `${kind} stays inside the rotated region`);
    }
    // A rotated region is a different area, so the field must actually change.
    assert.notDeepEqual(rotatedField.particles[0], field.particles[0], `${kind} honours the region rotation`);
  }
});

test('waterfall mist and ripples follow the rotated region and share one effect identity', () => {
  const flat = evaluateAtmosphere(authored('waterfall', { regionX: .3, regionY: .4, regionWidth: .4, regionHeight: .4 }), 1.5, 1);
  const mist = flat.overlays.find(overlay => overlay.type === 'particles');
  const rings = flat.overlays.find(overlay => overlay.type === 'ripples');
  assert.ok(mist && rings);
  assert.equal(mist.effectId, rings.effectId, 'mist and ripples share the effect identity');
  assert.equal(mist.renderPosition, rings.renderPosition);
  assert.deepEqual(mist.region, rings.region, 'both overlays use the same clip region');

  const turned = authored('waterfall', { regionX: .3, regionY: .4, regionWidth: .4, regionHeight: .4, regionRotation: 90 });
  const frame = effectRegionFrame(turned, turned.atmosphere[0]);
  const state = evaluateAtmosphere(turned, 1.5, 1);
  for (const overlay of state.overlays) {
    if (overlay.type === 'particles') for (const particle of overlay.particles) assert.ok(insideRotated(frame, particle), 'mist stays in the region');
    if (overlay.type === 'ripples') for (const ring of overlay.rings) {
      assert.ok(insideRotated(frame, ring), 'ripples stay on the rotated lower edge');
      assert.equal(ring.rotation, 90, 'the ripple line rotates with the region');
    }
  }
});

test('rotation does not rotate gravity, wind or fall direction', () => {
  const plain = evaluateAtmosphere(authored('rain', { count: 12, angle: 20, regionRotation: 0 }), 1.5, 1)
    .overlays.find(overlay => overlay.type === 'particles');
  const turned = evaluateAtmosphere(authored('rain', { count: 12, angle: 20, regionRotation: 70 }), 1.5, 1)
    .overlays.find(overlay => overlay.type === 'particles');
  // Streaks keep their output-frame slant, so the sprite rotation is unchanged.
  assert.deepEqual(plain.particles.map(p => p.rotation), turned.particles.map(p => p.rotation));
  const snowFlat = evaluateAtmosphere(authored('snow', { count: 8, regionRotation: 0 }), 1.5, 1)
    .overlays.find(overlay => overlay.type === 'particles');
  const snowTurned = evaluateAtmosphere(authored('snow', { count: 8, regionRotation: 45 }), 1.5, 1)
    .overlays.find(overlay => overlay.type === 'particles');
  assert.equal(snowFlat.particles.length, snowTurned.particles.length);
});

test('overlays carry effect identity and rendering position for routing', () => {
  const state = evaluateAtmosphere(authored('rain', { renderPosition: 'background' }), 1.5, 1);
  const overlay = state.overlays[0];
  assert.equal(overlay.effectId, 'effect-rain');
  assert.equal(overlay.kind, 'rain');
  assert.equal(overlay.renderPosition, 'background');
  assert.ok(overlay.region && overlay.region.halfWidth > 0, 'the clip region is part of the overlay');

  const behind = evaluateAtmosphere(authored('dust', { renderPosition: 'behindLayer', renderBehindLayerId: 'far' }), 1.5, 1);
  assert.equal(behind.overlays[0].renderPosition, 'behindLayer');
  assert.equal(behind.overlays[0].renderBehindLayerId, 'far');

  const fog = evaluateAtmosphere(authored('fog'), 1.5, 1).overlays[0];
  assert.equal(fog.renderPosition, 'foreground');
  assert.equal(fog.region, undefined, 'non-region effects are not clipped');
  assert.ok(fog.effectId);
});

test('rotated evaluation stays deterministic and never mutates the project', () => {
  const effect = authored('fireflies', { regionRotation: 17, regionX: .2, regionY: .2, regionWidth: .5, regionHeight: .5 });
  const snapshot = structuredClone(effect);
  const first = evaluateAtmosphere(effect, 1.25, 1);
  const second = evaluateAtmosphere(effect, 1.25, 1);
  assert.deepEqual(first, second);
  assert.deepEqual(effect, snapshot);
  // Layer targeting for leaves still intersects the selected artwork bounds.
  const leaves = authored('leaves', { target: 'layers', layerIds: ['near'], regionRotation: 0, regionWidth: 1, regionHeight: 1 });
  leaves.layers[1].width = 100; leaves.layers[1].height = 100; leaves.layers[1].x = -150;
  const field = evaluateAtmosphere(leaves, 1.5, 1).overlays.find(overlay => overlay.type === 'particles');
  for (const particle of field.particles) {
    assert.ok(particle.x >= -1e-6 && particle.x <= 100 + 1e-6, 'leaves stay over the artwork horizontally');
    assert.ok(particle.y >= 50 - 1e-6 && particle.y <= 150 + 1e-6, 'leaves stay over the artwork vertically');
  }
  assert.equal(effectRegion(effect.atmosphere[0]).rotation, 17);
});

test('several region effects keep their own identity, order and rendering position', () => {
  const target = scene();
  target.atmosphere = [
    { id: 'a', kind: 'dust', start: 0, duration: 4, renderPosition: 'background' },
    { id: 'b', kind: 'rain', start: 0, duration: 4, renderPosition: 'behindLayer', renderBehindLayerId: 'near' },
    { id: 'c', kind: 'snow', start: 0, duration: 4, renderPosition: 'foreground' },
  ];
  const state = evaluateAtmosphere(validateScene(target), 1.5, 1);
  assert.deepEqual(state.overlays.map(overlay => overlay.effectId), ['a', 'b', 'c'], 'overlay order follows the effect list');
  assert.deepEqual(state.overlays.map(overlay => overlay.renderPosition), ['background', 'behindLayer', 'foreground']);
  assert.deepEqual(evaluateAtmosphere(validateScene(structuredClone(target)), 1.5, 1), state, 'routing is deterministic');
  // Reordering the effects reorders the overlays instead of merging them.
  const reversed = validateScene(target);
  reversed.atmosphere.reverse();
  assert.deepEqual(evaluateAtmosphere(reversed, 1.5, 1).overlays.map(overlay => overlay.effectId), ['c', 'b', 'a']);
});

test('region rotation changes only the region geometry', () => {
  const base = { count: 32, speed: 20, sizeMin: 4, sizeMax: 9, opacityMin: .3, opacityMax: .8, seed: 5 };
  const flat = evaluateAtmosphere(authored('dust', { ...base, regionRotation: 0 }), 1.5, 1);
  const turned = evaluateAtmosphere(authored('dust', { ...base, regionRotation: 40 }), 1.5, 1);
  assert.equal(flat.overlays.length, turned.overlays.length, 'rotation never adds or removes overlays');
  const flatField = flat.overlays[0], turnedField = turned.overlays[0];
  assert.equal(flatField.type, turnedField.type);
  assert.deepEqual(flatField.particles.map(particle => particle.size), turnedField.particles.map(particle => particle.size), 'sizes are unaffected');
  assert.deepEqual(flatField.particles.map(particle => particle.opacity), turnedField.particles.map(particle => particle.opacity), 'opacities are unaffected');
  assert.notDeepEqual(flatField.particles.map(particle => [particle.x, particle.y]), turnedField.particles.map(particle => [particle.x, particle.y]), 'positions follow the rotated region');
  // The camera, layers and timing are untouched by the region orientation.
  const sceneA = authored('dust', { ...base, regionRotation: 0 }), sceneB = authored('dust', { ...base, regionRotation: 40 });
  assert.deepEqual(sceneA.layers, sceneB.layers);
  assert.equal(sceneA.atmosphere[0].start, sceneB.atmosphere[0].start);
  assert.equal(sceneA.atmosphere[0].duration, sceneB.atmosphere[0].duration);
});
