import { columnLonLat, field3 } from "@/components/globe/volume-math";
import { addPolylinePrimitive, type Segment } from "@/components/globe/layers/polylines";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";
import type { Volume } from "@/lib/volume";

const MIN_RAIN_G_KG = 0.02;

/** One column per grid point that has rain: from the highest rainy level down to the model terrain.
 *  Opacity follows the largest rain mixing ratio in the column. */
export function rainColumns(v: Volume, exaggeration: number): Segment[] {
  const rain = field3(v, "rain");
  const terrain = field3(v, "terrain");
  if (!rain) return [];
  const per = v.nx * v.ny;
  const segments: Segment[] = [];
  for (let y = 0; y < v.ny; y++) {
    for (let x = 0; x < v.nx; x++) {
      const i = y * v.nx + x;
      let top = -1;
      let peak = 0;
      for (let k = 0; k < v.nz; k++) {
        const q = rain[k * per + i]!;
        if (q >= MIN_RAIN_G_KG) {
          top = k;
          if (q > peak) peak = q;
        }
      }
      if (top < 0) continue;
      const [lon, lat] = columnLonLat(v, x, y);
      const ground = terrain?.[i] ?? 0;
      const topH = Math.max(v.header.levels_m[top]!, ground);
      segments.push({
        positions: [lon, lat, ground * exaggeration, lon, lat, topH * exaggeration],
        color: [0.6, 0.82, 1, Math.min(0.85, 0.2 + peak * 1.2)],
      });
    }
  }
  return segments;
}

export function createRainLayer(): GlobeLayer {
  let primitive: CesiumEntity = null;

  const remove = (viewer: CesiumViewer) => {
    if (!primitive) return;
    try {
      viewer.scene.primitives.remove(primitive);
    } catch {
      /* viewer already torn down */
    }
    primitive = null;
  };

  const build = (ctx: LayerContext) => {
    remove(ctx.viewer);
    if (!ctx.toggles.rain || !ctx.data.volume) return;
    primitive = addPolylinePrimitive(
      ctx.C,
      ctx.viewer,
      rainColumns(ctx.data.volume, ctx.exaggeration),
      2.5,
    );
  };

  return { build, update: build, dispose: remove };
}
