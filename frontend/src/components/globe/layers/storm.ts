import { groundHeight } from "@/components/globe/ground-height";
import {
  flashAlpha,
  flashPeriodS,
  pickStrokes,
  pinStrokes,
  REROLL_S,
  rng,
  STORM_MIN_POD,
  stormLevel,
  strokeCount,
  strokePath,
  type Stroke,
} from "@/lib/storm";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";
import type { ActiveFlash } from "./volumetric";

const FLASH_RGB: [number, number, number] = [224 / 255, 242 / 255, 254 / 255]; // pale blue, as before
const MAIN_WIDTH = 3.5;
const GLOW_WIDTH = 10;

interface Part {
  id: string;
  /** Brightness multiplier of this part relative to the stroke's flash. */
  gain: number;
}

/**
 * Lightning that you can see: when the storm score is good, jagged strokes flash at random across
 * the stormy area, more of them and faster as the score rises, and they are re-rolled every few
 * seconds so they move around the storm. All strokes are one primitive; the flash is a per-stroke
 * colour update each frame, not an entity with callbacks.
 */
export function createStormLayer(onFlashes?: (flashes: ActiveFlash[]) => void): GlobeLayer {
  let primitive: CesiumEntity = null;
  let removeTick: (() => void) | null = null;
  let current: LayerContext | null = null;
  let strokes: Stroke[] = [];
  let parts: Part[][] = [];
  let phases: number[] = [];
  let lastAlpha: number[] = [];
  let rolledAt = 0;
  let roll = 0;
  let builtBucket = 0;
  const bucketOf = (range: number) => Math.round(Math.log(Math.max(1, range)) / Math.log(1.4));

  const removePrimitive = (viewer: CesiumViewer) => {
    if (!primitive) return;
    try {
      viewer.scene.primitives.remove(primitive);
    } catch {
      /* viewer already torn down */
    }
    primitive = null;
  };

  const clear = (viewer: CesiumViewer) => {
    removeTick?.();
    removeTick = null;
    removePrimitive(viewer);
    current = null;
    strokes = [];
    onFlashes?.([]);
  };

  /** Pick this roll's strokes and rebuild the primitive. */
  const reroll = (ctx: LayerContext, now: number) => {
    const { C, viewer } = ctx;
    removePrimitive(viewer);
    rolledAt = now;
    strokes = [];
    parts = [];
    phases = [];
    lastAlpha = [];
    const storm = ctx.storm;
    if (!storm) return;

    const rand = rng(Math.floor(now / REROLL_S) * 2654435761 + roll++ * 97);
    if (storm.cells.length > 0) {
      const { count } = stormLevel(storm.cells);
      strokes = pickStrokes(storm.cells, count, rand);
    } else {
      // No storm map (no volume, or the user asked to see it): strokes around the pin.
      const pod = Math.max(storm.pinPod, STORM_MIN_POD);
      const ground =
        groundHeight(
          viewer.scene.globe,
          C.Cartographic.fromDegrees(storm.pin.lon, storm.pin.lat),
        ) ?? 0;
      // Spread them over what the camera sees: about as wide as the distance to the pin.
      const pinPos = C.Cartesian3.fromDegrees(
        storm.pin.lon,
        storm.pin.lat,
        ground * ctx.exaggeration,
      );
      const range = C.Cartesian3.distance(viewer.camera.positionWC, pinPos);
      builtBucket = bucketOf(range);
      const radiusDeg = Math.max(0.04, Math.min(0.35, (range * 0.9) / 111_000));
      strokes = pinStrokes(storm.pin, pod, strokeCount(pod), rand, radiusDeg, ground);
    }
    if (strokes.length === 0) return;

    const dark = new C.Color(FLASH_RGB[0], FLASH_RGB[1], FLASH_RGB[2], 0);
    const instances: CesiumEntity[] = [];
    strokes.forEach((s, i) => {
      const { main, branches } = strokePath(s, ctx.exaggeration);
      const list: Part[] = [];
      const add = (positions: number[], width: number, gain: number, tag: string) => {
        const id = `s${i}${tag}`;
        list.push({ id, gain });
        instances.push(
          new C.GeometryInstance({
            id,
            geometry: new C.PolylineGeometry({
              positions: C.Cartesian3.fromDegreesArrayHeights(positions),
              width,
              vertexFormat: C.PolylineColorAppearance.VERTEX_FORMAT,
            }),
            attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(dark) },
          }),
        );
      };
      add(main, GLOW_WIDTH, 0.22, "g"); // soft halo under the bolt
      add(main, MAIN_WIDTH, 1, "m");
      branches.forEach((b, k) => add(b, MAIN_WIDTH * 0.7, 0.7, `b${k}`));
      parts.push(list);
      phases.push(rand() * 8);
      lastAlpha.push(-1);
    });

    primitive = viewer.scene.primitives.add(
      new C.Primitive({
        geometryInstances: instances,
        appearance: new C.PolylineColorAppearance({ translucent: true }),
        asynchronous: false,
      }),
    );
  };

  const tick = () => {
    const ctx = current;
    if (!ctx) return;
    const now = performance.now() / 1000;
    if (now - rolledAt > REROLL_S) reroll(ctx, now);
    else if (ctx.storm && ctx.storm.cells.length === 0) {
      // No storm map: strokes follow the view, so spread them again when the camera zooms.
      const { C, viewer } = ctx;
      const g =
        groundHeight(
          viewer.scene.globe,
          C.Cartographic.fromDegrees(ctx.storm.pin.lon, ctx.storm.pin.lat),
        ) ?? 0;
      const pinPos = C.Cartesian3.fromDegrees(
        ctx.storm.pin.lon,
        ctx.storm.pin.lat,
        g * ctx.exaggeration,
      );
      if (bucketOf(C.Cartesian3.distance(viewer.camera.positionWC, pinPos)) !== builtBucket)
        reroll(ctx, now);
    }
    const { C } = ctx;
    const flashes: ActiveFlash[] = [];
    strokes.forEach((s, i) => {
      const a = flashAlpha(now, phases[i]!, flashPeriodS(s.pod), s.seed);
      if (a > 0) {
        const midH = ((s.groundM + s.originM) / 2) * ctx.exaggeration;
        const p = C.Cartesian3.fromDegrees(s.lon, s.lat, midH);
        flashes.push({
          worldPos: [p.x, p.y, p.z],
          intensity: a,
        });
      }
      if (!primitive || !primitive.ready) return;
      if (a === lastAlpha[i]) return;
      let ok = true;
      for (const part of parts[i]!) {
        const attrs = primitive.getGeometryInstanceAttributes(part.id);
        if (!attrs) {
          ok = false; // not ready on the first frame; try again next frame
          continue;
        }
        attrs.color = C.ColorGeometryInstanceAttribute.toValue(
          new C.Color(FLASH_RGB[0], FLASH_RGB[1], FLASH_RGB[2], a * part.gain),
        );
      }
      if (ok) lastAlpha[i] = a;
    });
    onFlashes?.(flashes);
  };

  const build = (ctx: LayerContext) => {
    const { viewer } = ctx;
    const wasRunning = removeTick !== null;
    current = ctx;
    if (!ctx.storm) {
      clear(viewer);
      return;
    }
    reroll(ctx, performance.now() / 1000);
    if (!wasRunning) removeTick = viewer.scene.preRender.addEventListener(tick);
  };

  return { build, update: build, dispose: clear, animates: () => strokes.length > 0 };
}
