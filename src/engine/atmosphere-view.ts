import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import type {
  AtmosphereOverlay, AtmosphereOverlayRegion, AtmosphereParticle, AtmosphereState,
} from '../camera/atmosphere.ts';
import type { CameraSceneConfig } from '../camera/types.ts';
import { resolvedDepth } from '../camera/layer-effects.ts';

/** An artwork layer's renderer container, in final render order. */
export interface AtmosphereLayerGroup { id: string; container: Container }

export interface AtmosphereViewOptions {
  /** The layer container; fog bands are inserted between artwork planes. */
  world: Container;
  /** Container for rays, particles and ripples, drawn above the artwork. */
  overlay: Container;
  /** Resolve a layer texture for leaves; returns undefined to fall back to a dot. */
  textureFor: (layerId?: string) => Texture | undefined;
  /**
   * The renderer's real artwork containers. Region effects use this to resolve
   * `behindLayer` and `background` positions without touching artwork order.
   */
  layerGroups?: () => AtmosphereLayerGroup[];
}

type ParticleVariant = 'dust' | 'leaves' | 'rain' | 'snow' | 'fireflies' | 'mist';
type TextureName = 'dot' | 'puff' | 'streak' | 'ring' | 'ray';

const textureCache = new WeakMap<AtmosphereViewOptions, Record<TextureName, Texture>>();

function makeTexture(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return Texture.WHITE;
  draw(context);
  return Texture.from(canvas);
}

function buildTextures(): Record<TextureName, Texture> {
  const dot = makeTexture(64, 64, context => {
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(.45, 'rgba(255,255,255,.72)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
  });
  const puff = makeTexture(160, 96, context => {
    // Deterministic lobes give a painterly cloud silhouette rather than a single dot.
    const lobes = [[.32, .54, .29], [.55, .44, .33], [.72, .58, .24], [.45, .62, .27]];
    for (const [cx, cy, radius] of lobes) {
      const gradient = context.createRadialGradient(cx * 160, cy * 96, 0, cx * 160, cy * 96, radius * 160);
      gradient.addColorStop(0, 'rgba(255,255,255,.62)');
      gradient.addColorStop(.55, 'rgba(255,255,255,.3)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 160, 96);
    }
  });
  const streak = makeTexture(32, 64, context => {
    const gradient = context.createLinearGradient(0, 0, 0, 64);
    gradient.addColorStop(0, 'rgba(255,255,255,0)');
    gradient.addColorStop(.25, 'rgba(255,255,255,.85)');
    gradient.addColorStop(.75, 'rgba(255,255,255,.85)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(10, 0, 12, 64);
  });
  const ring = makeTexture(96, 96, context => {
    context.strokeStyle = 'rgba(255,255,255,.9)';
    context.lineWidth = 5;
    context.beginPath();
    context.ellipse(48, 48, 36, 20, 0, 0, Math.PI * 2);
    context.stroke();
    context.strokeStyle = 'rgba(255,255,255,.25)';
    context.lineWidth = 12;
    context.stroke();
  });
  const ray = makeTexture(256, 128, context => {
    const horizontal = context.createLinearGradient(0, 0, 256, 0);
    horizontal.addColorStop(0, 'rgba(255,255,255,.95)');
    horizontal.addColorStop(.35, 'rgba(255,255,255,.4)');
    horizontal.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = horizontal;
    context.fillRect(0, 0, 256, 128);
    context.globalCompositeOperation = 'destination-in';
    const vertical = context.createLinearGradient(0, 0, 0, 128);
    vertical.addColorStop(0, 'rgba(255,255,255,0)');
    vertical.addColorStop(.2, 'rgba(255,255,255,1)');
    vertical.addColorStop(.8, 'rgba(255,255,255,1)');
    vertical.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = vertical;
    context.fillRect(0, 0, 256, 128);
  });
  return { dot, puff, streak, ring, ray };
}

function fit(pool: Sprite[], count: number, parent: Container): Sprite[] {
  while (pool.length < count) {
    const sprite = new Sprite();
    sprite.anchor.set(.5);
    parent.addChild(sprite);
    pool.push(sprite);
  }
  for (let index = 0; index < pool.length; index++) pool[index].visible = index < count;
  return pool;
}

/**
 * Sprite pool for one overlay body (particles or ripples) inside one effect.
 * `glow` keeps the firefly halo pool separate from the particle cores.
 */
interface OverlayPool { container: Container; sprite: Sprite[]; glow: Sprite[] }

/**
 * One independently routable container per Atmosphere effect.
 *
 * Each effect owns its container, its rotated-rectangle mask and its sprite
 * pools, so two region effects can sit at different stack positions while the
 * artwork order, Depth Planes and layer transforms stay untouched.
 */
interface EffectSlot {
  container: Container;
  mask: Graphics;
  maskKey: string;
  pools: Map<string, OverlayPool>;
  used: boolean;
  idleFrames: number;
}

const rad = (degrees: number) => degrees * Math.PI / 180;

/**
 * Draws evaluated atmosphere overlays with pooled, bounded sprites. Nothing is
 * animated here: every value comes from the AtmosphereState snapshot, so the
 * preview and deterministic frame export share exactly the same pixels.
 */
export function createAtmosphereView(options: AtmosphereViewOptions) {
  const textures = textureCache.get(options) ?? buildTextures();
  textureCache.set(options, textures);
  const fogContainer = new Container();
  const raysContainer = new Container();
  fogContainer.label = 'atmosphere-fog';
  raysContainer.label = 'atmosphere-rays';
  options.world.addChild(fogContainer);
  options.overlay.addChild(raysContainer);

  const fogPool: Sprite[] = [];
  const rayPool: Sprite[] = [];
  const slots = new Map<string, EffectSlot>();

  function slotFor(effectId: string): EffectSlot {
    let slot = slots.get(effectId);
    if (!slot) {
      const container = new Container();
      container.label = `atmosphere-effect-${effectId}`;
      const mask = new Graphics();
      mask.label = `atmosphere-mask-${effectId}`;
      slot = { container, mask, maskKey: '', pools: new Map(), used: false, idleFrames: 0 };
      slots.set(effectId, slot);
    }
    return slot;
  }

  function poolFor(slot: EffectSlot, key: string): OverlayPool {
    let pool = slot.pools.get(key);
    if (!pool) {
      const container = new Container();
      container.label = `atmosphere-${key}`;
      slot.container.addChild(container);
      pool = { container, sprite: [], glow: [] };
      slot.pools.set(key, pool);
    }
    return pool;
  }

  const hideAll = () => {
    fogPool.forEach(sprite => { sprite.visible = false; });
    rayPool.forEach(sprite => { sprite.visible = false; });
    for (const slot of slots.values()) {
      slot.used = false;
      for (const pool of slot.pools.values()) {
        pool.sprite.forEach(sprite => { sprite.visible = false; });
        pool.glow.forEach(sprite => { sprite.visible = false; });
      }
    }
  };

  function fogBounds(config: CameraSceneConfig) {
    // Physical fog sits between the far background and the midground. Effective
    // depth (including Depth Plane assignment) decides the insertion point, but
    // it never reorders the artwork stack itself.
    const target = config.layers.findIndex(layer => resolvedDepth(config, layer.id) >= .3);
    const index = target < 0 ? 0 : target;
    const groups = options.layerGroups?.() ?? [];
    // Resolve the index through the real container, because region effects may
    // also live inside `world` (background / behind-layer positions).
    const anchor = groups[index]?.container.parent === options.world ? groups[index]!.container : undefined;
    const childIndex = anchor ? options.world.getChildIndex(anchor) : 0;
    if (fogContainer.parent !== options.world || options.world.getChildIndex(fogContainer) !== childIndex) {
      options.world.addChildAt(fogContainer, Math.max(0, Math.min(childIndex, options.world.children.length - 1)));
    }
  }

  function drawFog(overlay: Extract<AtmosphereOverlay, { type: 'fog' }>, config: CameraSceneConfig) {
    const sprites = fit(fogPool, overlay.bands.length, fogContainer);
    overlay.bands.forEach((band, index) => {
      const sprite = sprites[index]!;
      sprite.texture = textures.puff;
      sprite.tint = parseInt(overlay.color.slice(1), 16);
      sprite.position.set(config.width / 2 + band.x + band.drift, band.y);
      sprite.scale.set(band.width / textures.puff.width, band.height / textures.puff.height);
      sprite.alpha = Math.min(1, band.alpha);
      sprite.visible = band.alpha > .002;
    });
    fogContainer.visible = true;
    fogBounds(config);
  }

  function drawRays(overlay: Extract<AtmosphereOverlay, { type: 'rays' }>) {
    const sprites = fit(rayPool, overlay.rays.length, raysContainer);
    overlay.rays.forEach((ray, index) => {
      const sprite = sprites[index]!;
      sprite.texture = textures.ray;
      sprite.tint = parseInt(overlay.color.slice(1), 16);
      sprite.position.set(ray.x, ray.y);
      sprite.rotation = ray.angle;
      sprite.scale.set(ray.length / textures.ray.width, Math.max(1, ray.width) / textures.ray.height);
      sprite.alpha = Math.min(.8, ray.alpha);
      sprite.blendMode = 'add';
      sprite.visible = ray.alpha > .002;
    });
  }

  function particleTexture(variant: ParticleVariant, overlay: Extract<AtmosphereOverlay, { type: 'particles' }>) {
    if (variant === 'rain') return textures.streak;
    if (variant === 'leaves') return options.textureFor(overlay.textureLayerId) ?? textures.dot;
    return textures.dot;
  }

  function drawParticles(overlay: Extract<AtmosphereOverlay, { type: 'particles' }>, pool: OverlayPool) {
    const variant = overlay.variant as ParticleVariant;
    const source = particleTexture(variant, overlay);
    const sprites = fit(pool.sprite, overlay.particles.length, pool.container);
    const tint = parseInt(overlay.color.slice(1), 16);
    overlay.particles.forEach((particle: AtmosphereParticle, index) => {
      const sprite = sprites[index]!;
      sprite.texture = source;
      sprite.tint = tint;
      sprite.position.set(particle.x, particle.y);
      sprite.rotation = particle.rotation * Math.PI / 180;
      if (variant === 'rain') {
        sprite.scale.set(Math.max(.2, (particle.width ?? 1.4) / 12), Math.max(1, particle.size) / textures.streak.height * 1.4);
      } else {
        sprite.scale.set(Math.max(1, particle.size) / source.width);
      }
      sprite.alpha = Math.min(1, particle.opacity);
      sprite.blendMode = variant === 'fireflies' ? 'add' : 'normal';
      sprite.visible = particle.opacity > .002;
    });
    if (variant === 'fireflies') {
      // The halo is clipped by the same mask as the cores, so no glow escapes the region.
      const glowSprites = fit(pool.glow, overlay.particles.length, pool.container);
      overlay.particles.forEach((particle, index) => {
        const sprite = glowSprites[index]!;
        sprite.texture = textures.dot;
        sprite.tint = tint;
        sprite.position.set(particle.x, particle.y);
        sprite.rotation = 0;
        sprite.scale.set(Math.max(1, particle.size * 3) / textures.dot.width);
        sprite.alpha = Math.min(.5, particle.opacity * overlay.glow * .5);
        sprite.blendMode = 'add';
        sprite.visible = particle.opacity > .002 && overlay.glow > .01;
      });
    }
  }

  function drawRipples(overlay: Extract<AtmosphereOverlay, { type: 'ripples' }>, pool: OverlayPool) {
    const sprites = fit(pool.sprite, overlay.rings.length, pool.container);
    const tint = parseInt(overlay.color.slice(1), 16);
    overlay.rings.forEach((ring, index) => {
      const sprite = sprites[index]!;
      sprite.texture = textures.ring;
      sprite.tint = tint;
      sprite.position.set(ring.x, ring.y);
      sprite.rotation = rad(ring.rotation ?? 0);
      sprite.scale.set(Math.max(2, ring.radius * 2) / textures.ring.width);
      sprite.alpha = Math.min(.8, ring.alpha);
      sprite.blendMode = 'add';
      sprite.visible = ring.alpha > .002;
    });
  }

  /** Route an effect container into the foreground, background or behind a layer. */
  function route(slot: EffectSlot, overlay: AtmosphereOverlay, cursor: Map<string, number>, anchors: Map<string, number>) {
    const groups = options.layerGroups?.() ?? [];
    const place = (parent: Container, key: string, anchorIndex: number) => {
      const base = anchors.get(key) ?? anchorIndex;
      anchors.set(key, base);
      const next = cursor.get(key) ?? 0;
      cursor.set(key, next + 1);
      const index = Math.max(0, Math.min(base + next, parent.children.length));
      if (slot.container.parent !== parent || parent.getChildIndex(slot.container) !== index) {
        parent.addChildAt(slot.container, index);
      }
    };
    if (overlay.renderPosition === 'background') {
      place(options.world, 'background', 0);
      return;
    }
    if (overlay.renderPosition === 'behindLayer') {
      const target = groups.find(group => group.id === overlay.renderBehindLayerId);
      if (target && target.container.parent === options.world) {
        place(options.world, `behind:${target.id}`, options.world.getChildIndex(target.container));
        return;
      }
    }
    // Foreground overlay (the default) uses the existing above-artwork container.
    place(options.overlay, 'foreground', options.overlay.children.length);
  }

  /** Clip an effect container to its exact rotated rectangle. */
  function applyMask(slot: EffectSlot, region?: AtmosphereOverlayRegion) {
    if (!region) {
      if (slot.container.mask) slot.container.mask = null;
      slot.maskKey = '';
      return;
    }
    const key = `${region.cx.toFixed(3)}|${region.cy.toFixed(3)}|${region.halfWidth.toFixed(3)}|${region.halfHeight.toFixed(3)}|${region.rotation.toFixed(3)}`;
    if (key !== slot.maskKey) {
      const angle = rad(region.rotation), cos = Math.cos(angle), sin = Math.sin(angle);
      const corner = (sx: number, sy: number) => {
        const x = sx * region.halfWidth, y = sy * region.halfHeight;
        return [region.cx + x * cos - y * sin, region.cy + x * sin + y * cos];
      };
      const points = [
        ...corner(-1, -1), ...corner(1, -1), ...corner(1, 1), ...corner(-1, 1),
      ];
      slot.mask.clear();
      slot.mask.poly(points).fill({ color: 0xffffff, alpha: 1 });
      slot.maskKey = key;
    }
    if (slot.container.mask !== slot.mask) {
      // The mask has to be in the display list; it is excluded from drawing while active.
      if (slot.mask.parent !== slot.container) slot.container.addChild(slot.mask);
      slot.container.mask = slot.mask;
    }
  }

  let currentConfig: CameraSceneConfig = { width: 1, height: 1, layers: [] } as unknown as CameraSceneConfig;

  function update(state: AtmosphereState) {
    hideAll();
    fogContainer.visible = false;
    let hasFog = false;
    const cursor = new Map<string, number>();
    const anchors = new Map<string, number>();

    for (const overlay of state.overlays) {
      if (overlay.type === 'fog') { hasFog = true; drawFog(overlay, currentConfig); continue; }
      if (overlay.type === 'rays') { drawRays(overlay); continue; }
      // Only region overlays (particles and ripples) are per-effect routable.
      if (!overlay.effectId) continue;
      const slot = slotFor(overlay.effectId);
      slot.used = true;
      slot.idleFrames = 0;
      route(slot, overlay, cursor, anchors);
      applyMask(slot, overlay.region);
      if (overlay.type === 'particles') {
        drawParticles(overlay, poolFor(slot, `particles:${overlay.variant}`));
      } else if (overlay.type === 'ripples') {
        drawRipples(overlay, poolFor(slot, 'ripples'));
      }
    }

    // Bounded pooling: effects that stop producing overlays are hidden at once and
    // released after a few idle frames so masks and sprites never accumulate.
    for (const [effectId, slot] of slots) {
      if (slot.used) continue;
      slot.idleFrames++;
      slot.container.visible = false;
      if (slot.idleFrames === 1 && slot.container.mask) slot.container.mask = null;
      if (slot.idleFrames < 8) continue;
      slots.delete(effectId);
      releaseSlot(slot);
    }
    for (const slot of slots.values()) slot.container.visible = slot.used;
    fogContainer.visible = hasFog;
  }

  function releaseSlot(slot: EffectSlot) {
    for (const pool of slot.pools.values()) pool.sprite.forEach(sprite => sprite.destroy());
    slot.pools.clear();
    slot.container.mask = null;
    slot.mask.destroy();
    slot.container.destroy({ children: true });
  }

  function configure(config: CameraSceneConfig) { currentConfig = config; }

  function destroy() {
    fogContainer.destroy({ children: true });
    raysContainer.destroy({ children: true });
    fogPool.forEach(sprite => sprite.destroy());
    rayPool.forEach(sprite => sprite.destroy());
    for (const [effectId, slot] of slots) { slots.delete(effectId); releaseSlot(slot); }
    Object.values(textures).forEach(texture => texture.destroy(true));
    textureCache.delete(options);
  }

  return { update, configure, destroy };
}

export type AtmosphereView = ReturnType<typeof createAtmosphereView>;
