// The scene is only redrawn when something on screen changes: every march of the clouds costs GPU
// time, and a phone that never rests heats up and throttles. Cesium (requestRenderMode) already
// redraws when the camera moves and when tiles arrive; this asks for the rest.

import type { CesiumViewer } from "@/components/globe/types";

export type Device = "desktop" | "phone" | "lite";

/** Time between frames while something moves; 0 is every frame the screen has. A lightning flash
 *  lasts 220 ms, so it is on screen for several frames even at the slowest of these. */
const MOVING_MS: Record<Device, number> = { desktop: 0, phone: 1000 / 30, lite: 1000 / 24 };
/** When all is still, a rare frame in case something changed without saying so. */
export const IDLE_MS = 2000;
/** After a change, keep drawing this long: geometry, textures and shaders take a few frames. */
const SETTLE_MS = 1000;
/** Longer at the start, while the sky's own textures arrive. */
const START_SETTLE_MS = 5000;

export function renderIntervalMs(busy: boolean, device: Device): number {
  return busy ? MOVING_MS[device] : IDLE_MS;
}

/** Should a frame be asked for now? It is drawn one screen refresh (`refreshMs`) later. */
export function frameDue(sinceMs: number, refreshMs: number, intervalMs: number): boolean {
  return sinceMs + Math.min(refreshMs, 17) >= intervalMs - 2;
}

/** Store `next` in `last` and say whether it differed. */
export function changed(last: number[], next: number[]): boolean {
  let differs = last.length !== next.length;
  next.forEach((v, i) => {
    if (last[i] !== v) differs = true;
    last[i] = v;
  });
  last.length = next.length;
  return differs;
}

export interface RenderDriver {
  /** Something in the scene changed: draw it. */
  invalidate(): void;
  destroy(): void;
}

export function createRenderDriver(
  viewer: CesiumViewer,
  options: {
    device: Device;
    /** True while something on screen moves by itself. */
    animating: () => boolean;
    /** How long a frame took to get onto the screen, while frames follow each other. */
    onFrameTime?: (ms: number, now: number) => void;
  },
): RenderDriver {
  const { scene } = viewer;
  let settleUntil = performance.now() + START_SETTLE_MS;
  let frame = 0;
  let previous = performance.now();
  let renderedAt = previous;
  let rendered = false;
  let wasLoading = false;
  // The longest screen refresh since the last drawn frame: a slow frame holds up the next one.
  let slowest: number | null = null;
  let waited = 0;

  const removeListener = scene.postRender.addEventListener(() => {
    rendered = true;
  });

  const tick = (now: number) => {
    if (viewer.isDestroyed?.()) return;
    frame = requestAnimationFrame(tick);
    const refresh = now - previous;
    previous = now;
    const loading = scene.globe ? !scene.globe.tilesLoaded : false;
    if (wasLoading && !loading) settleUntil = Math.max(settleUntil, now + SETTLE_MS);
    wasLoading = loading;

    if (slowest !== null) {
      slowest = Math.max(slowest, refresh);
      // Tile loads and hidden tabs make hitches that say nothing about the frame's own cost.
      if (++waited >= 2 || rendered) {
        if (!loading && !document.hidden) options.onFrameTime?.(slowest, now);
        slowest = null;
      }
    }
    if (rendered) {
      rendered = false;
      // Only frames that follow each other count; a lone frame after a rest is not measured.
      if (now - renderedAt < 500) {
        slowest = 0;
        waited = 0;
      }
      renderedAt = now;
    }

    const busy = now < settleUntil || loading || options.animating();
    if (frameDue(now - renderedAt, refresh, renderIntervalMs(busy, options.device)))
      scene.requestRender();
  };
  frame = requestAnimationFrame(tick);

  const invalidate = () => {
    if (viewer.isDestroyed?.()) return;
    settleUntil = performance.now() + SETTLE_MS;
    scene.requestRender();
  };
  document.addEventListener("visibilitychange", invalidate);

  return {
    invalidate,
    destroy() {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", invalidate);
      removeListener();
    },
  };
}
