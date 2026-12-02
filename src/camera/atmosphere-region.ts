/**
 * Shared rotated-rectangle geometry for Atmosphere regions.
 *
 * One convention is used everywhere (Region Selector editing, pointer hit
 * testing, numerical inspector fields, particle generation, particle wrapping,
 * clipping masks and waterfall placement):
 *
 *   - `x`, `y`, `width`, `height` are normalized 0..1 output-frame values.
 *   - `x`/`y` are the top-left of the *unrotated* local rectangle.
 *   - `rotation` is clockwise degrees around the rectangle centre.
 *   - The centre is derived, never stored: `cx = x + width / 2`.
 *
 * Rotation maths happens in output-frame pixels, because the frame is not
 * square: normalized units would skew the rotation. The helpers below convert
 * between normalized geometry, a pixel-space frame (centre + half extents) and
 * local rectangle coordinates (offsets from the centre, unrotated).
 */

export type RegionRenderPosition = 'foreground' | 'background' | 'behindLayer';

export const regionRenderPositions: RegionRenderPosition[] = ['foreground', 'background', 'behindLayer'];

/** Normalized minimum rectangle size, matching the existing regionWidth/Height floor. */
export const MIN_REGION_SIZE = .02;

export interface Point { x: number; y: number }

/** Normalized region geometry; rotation in degrees. */
export interface RegionGeometry {
  x: number; y: number; width: number; height: number; rotation: number;
}

/** The same region in output-frame pixels, ready for transforms and masks. */
export interface RegionFrame {
  cx: number; cy: number;
  halfWidth: number; halfHeight: number;
  rotation: number;
  /** Composition size the frame was built for. */
  width: number; height: number;
}

export interface RegionBounds { x: number; y: number; width: number; height: number }

const rad = (degrees: number) => degrees * Math.PI / 180;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Rotation folded into (-180, 180]; used by validation and the inspector. */
export function normalizeRotation(degrees: number): number {
  const value = finite(degrees, 0);
  return ((value % 360) + 540) % 360 - 180;
}

/** Rotate a vector clockwise (SVG-positive) by `degrees`. */
export function rotateVector(point: Point, degrees: number): Point {
  if (!degrees) return { x: point.x, y: point.y };
  const angle = rad(degrees), c = Math.cos(angle), s = Math.sin(angle);
  return { x: point.x * c - point.y * s, y: point.x * s + point.y * c };
}

/** Build the pixel-space frame for normalized geometry. */
export function regionFrame(region: RegionGeometry, width: number, height: number): RegionFrame {
  const halfWidth = Math.max(.5, Math.abs(finite(region.width, 0)) * width / 2);
  const halfHeight = Math.max(.5, Math.abs(finite(region.height, 0)) * height / 2);
  return {
    cx: (finite(region.x, 0) + finite(region.width, 0) / 2) * width,
    cy: (finite(region.y, 0) + finite(region.height, 0) / 2) * height,
    halfWidth, halfHeight,
    rotation: normalizeRotation(region.rotation),
    width, height,
  };
}

/** Normalized geometry from a pixel-space frame. */
export function frameRegionGeometry(frame: RegionFrame): RegionGeometry {
  return {
    x: (frame.cx - frame.halfWidth) / Math.max(1e-6, frame.width),
    y: (frame.cy - frame.halfHeight) / Math.max(1e-6, frame.height),
    width: frame.halfWidth * 2 / Math.max(1e-6, frame.width),
    height: frame.halfHeight * 2 / Math.max(1e-6, frame.height),
    rotation: normalizeRotation(frame.rotation),
  };
}

/** Local rectangle offset (from the centre, unrotated) → output-frame pixels. */
export function regionLocalToFrame(frame: RegionFrame, local: Point): Point {
  const rotated = rotateVector(local, frame.rotation);
  return { x: frame.cx + rotated.x, y: frame.cy + rotated.y };
}

/** Output-frame pixels → local rectangle offset (from the centre, unrotated). */
export function regionFrameToLocal(frame: RegionFrame, point: Point): Point {
  return rotateVector({ x: point.x - frame.cx, y: point.y - frame.cy }, -frame.rotation);
}

/** Four corners in output-frame pixels, clockwise from the top-left. */
export function regionCorners(frame: RegionFrame): Point[] {
  const { halfWidth: hw, halfHeight: hh } = frame;
  return [
    regionLocalToFrame(frame, { x: -hw, y: -hh }),
    regionLocalToFrame(frame, { x: hw, y: -hh }),
    regionLocalToFrame(frame, { x: hw, y: hh }),
    regionLocalToFrame(frame, { x: -hw, y: hh }),
  ];
}

/** Point-in-rotated-rectangle test, done in local space so no AABB is involved. */
export function regionContainsPoint(frame: RegionFrame, point: Point): boolean {
  const local = regionFrameToLocal(frame, point);
  return Math.abs(local.x) <= frame.halfWidth + 1e-6 && Math.abs(local.y) <= frame.halfHeight + 1e-6;
}

/** Axis-aligned bounds of the rotated rectangle, in output-frame pixels. */
export function regionRotatedBounds(frame: RegionFrame): RegionBounds {
  const points = regionCorners(frame);
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** Half extents of the rotated rectangle along the frame axes. */
export function regionHalfExtents(halfWidth: number, halfHeight: number, rotation: number) {
  const angle = rad(rotation);
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  return { x: halfWidth * c + halfHeight * s, y: halfWidth * s + halfHeight * c };
}

/** Clamp geometry to a valid normalized rectangle (no rotation fitting). */
export function clampRegionGeometry(region: RegionGeometry, minSize = MIN_REGION_SIZE): RegionGeometry {
  const width = clamp(finite(region.width, 1), minSize, 1);
  const height = clamp(finite(region.height, 1), minSize, 1);
  return {
    x: clamp(finite(region.x, 0), 0, 1 - width),
    y: clamp(finite(region.y, 0), 0, 1 - height),
    width, height,
    rotation: normalizeRotation(region.rotation),
  };
}

/**
 * Clamp geometry so the *rotated* rectangle still fits inside the composition.
 *
 * Rotation can push corners past the frame edge even when the unrotated box is
 * inside it, so this shrinks (uniformly, around the centre) when the rotated
 * extents cannot fit and then translates the rectangle back inside. Geometry is
 * never left invalid; the result always satisfies the region contract.
 */
export function fitRegionToFrame(
  region: RegionGeometry, width: number, height: number, minSize = MIN_REGION_SIZE,
): RegionGeometry {
  const base = clampRegionGeometry(region, minSize);
  const frame = regionFrame(base, width, height);
  const extents = regionHalfExtents(frame.halfWidth, frame.halfHeight, frame.rotation);

  let factor = 1;
  if (extents.x * 2 > width) factor = Math.min(factor, width / (extents.x * 2));
  if (extents.y * 2 > height) factor = Math.min(factor, height / (extents.y * 2));

  const halfWidth = Math.max(minSize * width / 2, frame.halfWidth * factor);
  const halfHeight = Math.max(minSize * height / 2, frame.halfHeight * factor);
  const fit = regionHalfExtents(halfWidth, halfHeight, frame.rotation);
  const cx = clamp(frame.cx, fit.x, Math.max(fit.x, width - fit.x));
  const cy = clamp(frame.cy, fit.y, Math.max(fit.y, height - fit.y));
  return frameRegionGeometry({ ...frame, cx, cy, halfWidth, halfHeight });
}

/** Read the normalized region of an Atmosphere effect (rotation defaults to 0). */
export function effectRegion(effect: {
  regionX?: number; regionY?: number; regionWidth?: number; regionHeight?: number; regionRotation?: number;
}): RegionGeometry {
  return {
    x: finite(effect.regionX, 0), y: finite(effect.regionY, 0),
    width: finite(effect.regionWidth, 1), height: finite(effect.regionHeight, 1),
    rotation: normalizeRotation(finite(effect.regionRotation, 0)),
  };
}

/** The frame-space geometry the renderer masks with, for one scene size. */
export function effectRegionFrame(
  scene: { width: number; height: number },
  effect: Parameters<typeof effectRegion>[0],
): RegionFrame {
  return regionFrame(fitRegionToFrame(effectRegion(effect), scene.width, scene.height), scene.width, scene.height);
}
