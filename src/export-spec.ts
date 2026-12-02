export const EXPORT_FPS = 60;
export const MAX_EXPORT_DURATION_SECONDS = 10 * 60;
export const MAX_EXPORT_FRAMES = EXPORT_FPS * MAX_EXPORT_DURATION_SECONDS;
export const MAX_EXPORT_PAYLOAD_BYTES = 80 * 1024 * 1024;
export const MAX_EXPORT_ASSET_BYTES = 40 * 1024 * 1024;

export function exportFrameCount(scene: { totalFrames: number; fps: number }): number {
  return Math.max(1, Math.round(scene.totalFrames / scene.fps * EXPORT_FPS));
}
