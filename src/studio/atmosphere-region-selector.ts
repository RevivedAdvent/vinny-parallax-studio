import type { CameraSceneConfig } from '../camera/types.ts';
import {
  fitRegionToFrame, frameRegionGeometry, MIN_REGION_SIZE, normalizeRotation, regionContainsPoint, regionCorners,
  regionFrame, regionFrameToLocal, regionLocalToFrame, type Point, type RegionGeometry, type RegionFrame,
} from '../camera/atmosphere-region.ts';

/**
 * The shared Region Selector tool for the Atmosphere workspace.
 *
 * A selected region is workspace state, not project content: it is remembered
 * per scene for the current application session and is only copied into an
 * effect when the user presses "Use Selected Region". Each effect then owns an
 * independent copy.
 *
 * The tool is deliberately independent of the evaluator and of PixiJS. It draws
 * an SVG guide over the engine canvas, converts pointer positions through the
 * displayed canvas rectangle, and hands normalized output-frame geometry back to
 * the workspace. The overlay is never part of the rendered or exported frame.
 */

export interface SelectedAtmosphereRegion extends RegionGeometry {}

export interface AtmosphereRegionSelectorOptions {
  getScene: () => CameraSceneConfig;
  getSceneKey: () => string;
  notify: (message: string) => void;
  /** Fired whenever the selection changes: drawing, moving, resizing, rotating, clearing. */
  onChange?: () => void;
}

interface HandleDef {
  /** Free local edges moved by this handle; the opposite edge stays fixed. */
  edgeX?: 'left' | 'right';
  edgeY?: 'top' | 'bottom';
  corner: boolean;
  cursor: string;
}

const handleDefs: HandleDef[] = [
  { edgeX: 'left', edgeY: 'top', corner: true, cursor: 'nwse-resize' },
  { edgeX: 'right', edgeY: 'top', corner: true, cursor: 'nesw-resize' },
  { edgeX: 'right', edgeY: 'bottom', corner: true, cursor: 'nwse-resize' },
  { edgeX: 'left', edgeY: 'bottom', corner: true, cursor: 'nesw-resize' },
  { edgeY: 'top', corner: false, cursor: 'ns-resize' },
  { edgeX: 'right', corner: false, cursor: 'ew-resize' },
  { edgeY: 'bottom', corner: false, cursor: 'ns-resize' },
  { edgeX: 'left', corner: false, cursor: 'ew-resize' },
];

type Gesture =
  | { kind: 'draw'; start: Point; current: Point }
  | { kind: 'move'; start: Point; region: RegionGeometry }
  | { kind: 'resize'; handle: number; region: RegionGeometry; frame: RegionFrame }
  | { kind: 'rotate'; region: RegionGeometry; centre: Point; startAngle: number };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function createAtmosphereRegionSelector(options: AtmosphereRegionSelectorOptions) {
  /** Per-scene selections, keyed by the workspace scene key. Session-only state. */
  const selections = new Map<string, RegionGeometry>();
  // The guide is created on first activation: the workspace markup, and the engine
  // canvas, do not exist yet when the studio module is evaluated.
  let viewer: HTMLElement | null = null;
  let host: HTMLElement | null = null;
  let overlay: HTMLDivElement | null = null;
  let svg: SVGSVGElement | null = null;

  let active = false;
  let awaitingDraw = false;
  let gesture: Gesture | null = null;
  let shiftHeld = false;
  let frameRequest = 0;

  const scene = () => options.getScene();
  const key = () => options.getSceneKey();

  /** The active scene's reusable selection. */
  const region = (): RegionGeometry | null => selections.get(key()) ?? null;

  function setRegion(next: RegionGeometry | null, notifyChange = true) {
    // A stored region always wins over the "drag to draw" prompt, so numeric edits
    // and imports behave the same whether or not the region was drawn in this session.
    if (!next) { selections.delete(key()); awaitingDraw = false; }
    else {
      awaitingDraw = false;
      const cfg = scene();
      selections.set(key(), fitRegionToFrame(next, cfg.width, cfg.height, MIN_REGION_SIZE));
    }
    schedule();
    if (notifyChange) options.onChange?.();
  }

  /** Update the selection numerically (inspector fields), clamped to the frame. */
  function update(partial: Partial<RegionGeometry>) {
    const cfg = scene();
    const current = region() ?? { x: 0, y: 0, width: .5, height: .5, rotation: 0 };
    const merged: RegionGeometry = {
      x: partial.x ?? current.x, y: partial.y ?? current.y,
      width: partial.width ?? current.width, height: partial.height ?? current.height,
      rotation: partial.rotation ?? current.rotation,
    };
    setRegion({ ...merged, rotation: normalizeRotation(merged.rotation) });
  }

  function engineCanvas(): HTMLCanvasElement | null | undefined {
    return host?.querySelector('canvas');
  }

  /** Create (once) and attach the SVG guide over the existing preview. */
  function ensureOverlay(): boolean {
    if (overlay) return true;
    viewer = document.getElementById('viewer');
    host = document.getElementById('canvas-host');
    if (!viewer || !host) return false;
    const element = document.createElement('div');
    element.className = 'atmosphere-region-overlay';
    element.id = 'atmosphere-region-overlay';
    element.innerHTML = '<svg class="atmosphere-region-svg" aria-hidden="true"></svg>';
    element.hidden = true;
    viewer.append(element);
    overlay = element;
    svg = element.querySelector('svg') as SVGSVGElement;
    wirePointerEvents(element);
    const observer = new ResizeObserver(() => schedule());
    observer.observe(viewer);
    observer.observe(host);
    window.addEventListener('resize', schedule);
    return true;
  }

  /** Displayed rectangle of the engine canvas; letterboxing is already included. */
  function canvasRect() {
    const canvas = engineCanvas();
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    return rect;
  }

  /** Pointer position in composition pixels. */
  function pointerPoint(event: PointerEvent): Point {
    const cfg = scene(), rect = canvasRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (event.clientX - rect.left) / rect.width * cfg.width,
      y: (event.clientY - rect.top) / rect.height * cfg.height,
    };
  }

  const normalised = (point: Point, cfg: CameraSceneConfig): Point =>
    ({ x: clamp(point.x / cfg.width, 0, 1), y: clamp(point.y / cfg.height, 0, 1) });

  // ---- geometry helpers -------------------------------------------------------

  function handlePoints(frame: RegionFrame): Point[] {
    const hw = frame.halfWidth, hh = frame.halfHeight;
    return [
      { x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh },
      { x: 0, y: -hh }, { x: hw, y: 0 }, { x: 0, y: hh }, { x: -hw, y: 0 },
    ].map(local => regionLocalToFrame(frame, local));
  }

  /** Rotation grip sits outside the top edge, along the region's own up direction. */
  function rotationPoint(frame: RegionFrame, scale: number): Point {
    const offset = 26 / Math.max(1e-6, scale);
    return regionLocalToFrame(frame, { x: 0, y: -frame.halfHeight - offset });
  }

  function handleAt(point: Point, frame: RegionFrame, scale: number): number | null {
    const reach = 9 / Math.max(1e-6, scale);
    const points = handlePoints(frame);
    for (let index = 0; index < points.length; index++) {
      const handle = points[index]!;
      if (Math.hypot(handle.x - point.x, handle.y - point.y) <= reach) return index;
    }
    return null;
  }

  // ---- drawing ----------------------------------------------------------------

  function schedule() {
    if (frameRequest) return;
    frameRequest = requestAnimationFrame(() => { frameRequest = 0; draw(); });
  }

  function draw() {
    const cfg = scene(), rect = canvasRect();
    if (!active || !rect || !ensureOverlay() || !overlay || !svg) {
      if (overlay) overlay.hidden = true;
      return;
    }
    overlay.hidden = false;
    const viewerRect = viewer!.getBoundingClientRect();
    overlay.style.left = `${rect.left - viewerRect.left}px`;
    overlay.style.top = `${rect.top - viewerRect.top}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    svg.setAttribute('viewBox', `0 0 ${cfg.width} ${cfg.height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const scale = rect.width / Math.max(1, cfg.width);
    const unit = (pixels: number) => pixels / Math.max(1e-6, scale);

    const current = gesture?.kind === 'draw' ? drawGeometry(gesture) ?? region() : region();
    if (!current) { svg.innerHTML = ''; return; }
    const frame = regionFrame(current, cfg.width, cfg.height);
    const corners = regionCorners(frame).map(point => `${point.x},${point.y}`).join(' ');
    const points = handlePoints(frame);
    const grip = rotationPoint(frame, scale);
    const topMid = points[4]!;
    const centre = { x: frame.cx, y: frame.cy };
    const parts: string[] = [
      `<polygon class="region-outline" points="${corners}" fill="none" stroke="#d6b17e" stroke-width="${unit(1.4)}"/>`,
      `<polygon class="region-fill" points="${corners}" fill="#d6b17e" fill-opacity=".07"/>`,
    ];
    if (current.rotation) {
      parts.push(`<line x1="${centre.x}" y1="${centre.y}" x2="${topMid.x}" y2="${topMid.y}" stroke="#d6b17e" stroke-opacity=".45" stroke-width="${unit(1)}"/>`);
    }
    parts.push(`<line class="region-rotation-link" x1="${topMid.x}" y1="${topMid.y}" x2="${grip.x}" y2="${grip.y}" stroke="#d6b17e" stroke-width="${unit(1.1)}"/>`);
    parts.push(`<circle class="region-rotation-handle" cx="${grip.x}" cy="${grip.y}" r="${unit(5)}" fill="#0f150f" stroke="#d6b17e" stroke-width="${unit(1.6)}"/>`);
    points.forEach((handle, index) => {
      parts.push(`<rect class="region-handle" data-handle="${index}" x="${handle.x - unit(4.5)}" y="${handle.y - unit(4.5)}" width="${unit(9)}" height="${unit(9)}" fill="#0f150f" stroke="#d6b17e" stroke-width="${unit(1.5)}"/>`);
    });
    parts.push(`<g class="region-centre" stroke="#d6b17e" stroke-width="${unit(1)}" stroke-opacity=".8"><line x1="${centre.x - unit(6)}" y1="${centre.y}" x2="${centre.x + unit(6)}" y2="${centre.y}"/><line x1="${centre.x}" y1="${centre.y - unit(6)}" x2="${centre.x}" y2="${centre.y + unit(6)}"/></g>`);
    if (current.rotation) {
      parts.push(`<text class="region-rotation-label" x="${centre.x}" y="${centre.y - unit(10)}" fill="#d6b17e" font-size="${unit(11)}" text-anchor="middle" dominant-baseline="middle">${Math.round(current.rotation)}°</text>`);
    }
    svg.innerHTML = parts.join('');
  }

  function drawGeometry(drag: Extract<Gesture, { kind: 'draw' }>) {
    const cfg = scene();
    const a = normalised(drag.start, cfg), b = normalised(drag.current, cfg);
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    const width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
    if (width < MIN_REGION_SIZE || height < MIN_REGION_SIZE) return null;
    return { x, y, width, height, rotation: 0 };
  }

  // ---- gestures ---------------------------------------------------------------

  function beginDraw(event: PointerEvent, start: Point) {
    gesture = { kind: 'draw', start, current: start };
    overlay?.setPointerCapture(event.pointerId);
    overlay?.classList.add('is-drawing');
    schedule();
  }

  /** Last pointer-down hit test, exposed through `debug()` for tests and troubleshooting. */
  let lastHit: unknown = null;

  function beginEvent(event: PointerEvent) {
    const cfg = scene();
    const point = pointerPoint(event);
    const current = region();

    if (awaitingDraw || !current) { beginDraw(event, point); awaitingDraw = false; return; }

    const frame = regionFrame(current, cfg.width, cfg.height);
    const rect = canvasRect();
    const scale = rect ? rect.width / Math.max(1, cfg.width) : 1;

    if (Math.hypot(rotationPoint(frame, scale).x - point.x, rotationPoint(frame, scale).y - point.y) <= 11 / Math.max(1e-6, scale)) {
      gesture = {
        kind: 'rotate', region: current,
        centre: { x: frame.cx, y: frame.cy },
        startAngle: Math.atan2(point.y - frame.cy, point.x - frame.cx),
      };
    } else {
      const handle = handleAt(point, frame, scale);
      lastHit = { point, scale, frame, handle, rect: canvasRect(), handles: handlePoints(frame) };
      if (handle !== null) gesture = { kind: 'resize', handle, region: current, frame };
      else if (regionContainsPoint(frame, point)) gesture = { kind: 'move', start: point, region: current };
      // Dragging outside an existing region starts a brand-new rectangle.
      else { beginDraw(event, point); return; }
    }
    overlay?.setPointerCapture(event.pointerId);
    overlay?.classList.add('is-editing');
    schedule();
  }

  function moveEvent(event: PointerEvent) {
    if (!gesture) return;
    const cfg = scene();
    const point = pointerPoint(event);

    if (gesture.kind === 'draw') {
      gesture.current = point;
      schedule();
      return;
    }
    if (gesture.kind === 'move') {
      const dx = (point.x - gesture.start.x) / Math.max(1, cfg.width);
      const dy = (point.y - gesture.start.y) / Math.max(1, cfg.height);
      setRegion({ ...gesture.region, x: gesture.region.x + dx, y: gesture.region.y + dy });
      return;
    }
    if (gesture.kind === 'rotate') {
      const angle = Math.atan2(point.y - gesture.centre.y, point.x - gesture.centre.x);
      let degrees = gesture.region.rotation + (angle - gesture.startAngle) * 180 / Math.PI;
      if (shiftHeld) degrees = Math.round(degrees / 15) * 15;
      setRegion({ ...gesture.region, rotation: normalizeRotation(degrees) });
      return;
    }

    // Resize: resolve the free edges in local region space, anchored on the fixed side.
    const { frame, region: start } = gesture;
    const definition = handleDefs[gesture.handle]!;
    const local = regionFrameToLocal(frame, point);
    const minWidth = Math.max(2, MIN_REGION_SIZE * cfg.width);
    const minHeight = Math.max(2, MIN_REGION_SIZE * cfg.height);
    let left = -frame.halfWidth, right = frame.halfWidth;
    let top = -frame.halfHeight, bottom = frame.halfHeight;
    if (definition.edgeX === 'left') left = Math.min(local.x, right - minWidth);
    if (definition.edgeX === 'right') right = Math.max(local.x, left + minWidth);
    if (definition.edgeY === 'top') top = Math.min(local.y, bottom - minHeight);
    if (definition.edgeY === 'bottom') bottom = Math.max(local.y, top + minHeight);

    if (shiftHeld && definition.corner) {
      // Preserve the starting aspect ratio anchored on the fixed corner.
      const ratio = (frame.halfWidth * 2) / Math.max(1e-6, frame.halfHeight * 2);
      const height = Math.max(minHeight, (right - left) / ratio);
      if (definition.edgeY === 'top') top = bottom - height; else bottom = top + height;
    }

    const centre = regionLocalToFrame(frame, { x: (left + right) / 2, y: (top + bottom) / 2 });
    setRegion(frameRegionGeometry({
      ...frame, cx: centre.x, cy: centre.y,
      halfWidth: (right - left) / 2, halfHeight: (bottom - top) / 2,
    }));
  }

  function endEvent(event: PointerEvent, commit: boolean) {
    if (!gesture) return;
    const ending = gesture;
    gesture = null;
    overlay?.classList.remove('is-drawing', 'is-editing');
    if (overlay?.hasPointerCapture(event.pointerId)) overlay.releasePointerCapture(event.pointerId);
    if (ending.kind === 'draw') {
      const drawn = drawGeometry(ending);
      if (drawn && commit) {
        setRegion(drawn);
        options.notify(`Region selected · ${Math.round(drawn.width * 100)}% × ${Math.round(drawn.height * 100)}%`);
      }
    } else if (!commit) {
      // Escape or cancel restores the geometry the gesture started from.
      setRegion(ending.region);
    }
    schedule();
  }

  function wirePointerEvents(element: HTMLDivElement) {
    element.addEventListener('pointerdown', event => {
      if (!active || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      beginEvent(event);
    });
    element.addEventListener('pointermove', event => { if (!gesture) return; moveEvent(event); });
    element.addEventListener('pointerup', event => endEvent(event, true));
    element.addEventListener('pointercancel', event => endEvent(event, false));
  }

  // Escape cancels the unfinished gesture; it never blocks other workspaces.
  window.addEventListener('keydown', event => {
    if (!active) return;
    if (event.key === 'Shift') shiftHeld = true;
    if (event.key !== 'Escape' || !gesture) return;
    const cancelling = gesture;
    gesture = null;
    overlay?.classList.remove('is-drawing', 'is-editing');
    if (cancelling.kind !== 'draw') setRegion(cancelling.region);
    schedule();
  });
  window.addEventListener('keyup', event => { if (event.key === 'Shift') shiftHeld = false; });
  window.addEventListener('blur', () => { shiftHeld = false; });

  // ---- lifecycle --------------------------------------------------------------

  function activate() {
    active = true;
    awaitingDraw = !region();
    ensureOverlay();
    if (overlay) {
      overlay.hidden = false;
      overlay.classList.add('is-active');
    }
    draw();
    options.onChange?.();
  }

  function deactivate() {
    active = false;
    gesture = null;
    awaitingDraw = false;
    overlay?.classList.remove('is-active', 'is-drawing', 'is-editing');
    if (overlay) overlay.hidden = true;
    schedule();
  }

  function clear() {
    selections.delete(key());
    awaitingDraw = false;
    schedule();
    options.onChange?.();
  }

  function newRegion() {
    awaitingDraw = true;
    options.notify('Drag on the composition to create a new region.');
  }

  return {
    activate, deactivate, clear, newRegion, update, setRegion, region,
    isActive: () => active,
    awaitingDraw: () => awaitingDraw,
    refresh: () => { schedule(); },
    status: () => {
      const current = region();
      if (!current) return { selected: false, text: 'No region selected.', summary: '' };
      const width = Math.round(current.width * 100), height = Math.round(current.height * 100);
      const rotation = Math.round(normalizeRotation(current.rotation));
      const summary = `${width}% × ${height}%${rotation ? ` · ${rotation}°` : ''}`;
      return { selected: true, text: `Selected · ${summary}`, summary };
    },
    /** Structured snapshot for the workspace (also used by browser tests). */
    debug: () => ({ active, awaitingDraw, region: region(), overlayHidden: overlay?.hidden ?? true, lastHit }),
    destroy: () => {
      overlay?.remove();
      overlay = null;
      svg = null;
    },
  };
}

export type AtmosphereRegionSelector = ReturnType<typeof createAtmosphereRegionSelector>;
