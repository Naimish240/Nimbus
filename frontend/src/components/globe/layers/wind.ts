import { colorAt, WIND_SPEED } from "@/lib/colormap";
import { columnLonLat, field3, nearestLevel } from "@/components/globe/volume-math";
import { addPolylinePrimitive, type Segment } from "@/components/globe/layers/polylines";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";
import type { Volume } from "@/lib/volume";

/** Heights (m above sea level) where wind arrows are drawn; each snaps to the nearest volume level. */
export const WIND_HEIGHTS_M = [500, 1500, 3000, 5500, 9000, 12000];
const ARROWS_ACROSS = 10;
const METRES_PER_MS = 700; // arrow length per m/s of wind
const MIN_SPEED = 1;

/** Arrows at real heights: shaft plus two barbs, length and colour from the wind speed. */
export function windArrows(v: Volume, exaggeration: number): Segment[] {
  const u = field3(v, "u");
  const w = field3(v, "v");
  if (!u || !w) return [];
  const per = v.nx * v.ny;
  const stride = Math.max(1, Math.round(Math.max(v.nx, v.ny) / ARROWS_ACROSS));
  const levels = [...new Set(WIND_HEIGHTS_M.map((h) => nearestLevel(v.header.levels_m, h)))];
  const segments: Segment[] = [];
  for (const k of levels) {
    const height = v.header.levels_m[k]! * exaggeration;
    for (let y = 0; y < v.ny; y += stride) {
      for (let x = 0; x < v.nx; x += stride) {
        const i = k * per + y * v.nx + x;
        const uu = u[i]!;
        const vv = w[i]!;
        if (Number.isNaN(uu) || Number.isNaN(vv)) continue; // below ground
        const speed = Math.hypot(uu, vv);
        if (speed < MIN_SPEED) continue;
        const [lon, lat] = columnLonLat(v, x, y);
        const cosLat = Math.cos((lat * Math.PI) / 180);
        const toDeg = (east: number, north: number): [number, number] => [
          lon + east / (111320 * cosLat),
          lat + north / 110574,
        ];
        const len = speed * METRES_PER_MS;
        const dir = Math.atan2(vv, uu);
        const tail = toDeg(-Math.cos(dir) * len * 0.5, -Math.sin(dir) * len * 0.5);
        const head = toDeg(Math.cos(dir) * len * 0.5, Math.sin(dir) * len * 0.5);
        const barb = (angle: number) =>
          toDeg(
            Math.cos(dir) * len * 0.5 + Math.cos(dir + angle) * len * 0.3,
            Math.sin(dir) * len * 0.5 + Math.sin(dir + angle) * len * 0.3,
          );
        const b1 = barb(Math.PI * 0.85);
        const b2 = barb(-Math.PI * 0.85);
        const [r, g, b] = colorAt(WIND_SPEED, speed);
        segments.push({
          positions: [
            tail[0],
            tail[1],
            height,
            head[0],
            head[1],
            height,
            b1[0],
            b1[1],
            height,
            head[0],
            head[1],
            height,
            b2[0],
            b2[1],
            height,
          ],
          color: [r / 255, g / 255, b / 255, 0.9],
        });
      }
    }
  }
  return segments;
}

export function createWindLayer(): GlobeLayer {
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
    if (!ctx.toggles.wind || !ctx.data.volume) return;
    primitive = addPolylinePrimitive(
      ctx.C,
      ctx.viewer,
      windArrows(ctx.data.volume, ctx.exaggeration),
      2,
    );
  };

  return { build, update: build, dispose: remove };
}
