import { gridOutline } from "@/components/globe/volume-math";
import { addPolylinePrimitive, type Segment } from "@/components/globe/layers/polylines";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";
import type { Volume } from "@/lib/volume";

/** A wireframe box around a WRF domain: the grid edge at the ground and at the top of the volume,
 *  joined at the corners. */
export function domainBox(v: Volume, exaggeration: number): Segment[] {
  const ring = gridOutline(v);
  const top = v.header.levels_m[v.nz - 1]! * exaggeration;
  const color: [number, number, number, number] = [1, 0.85, 0.3, 0.9];
  const at = (h: number) => ring.flatMap(([lon, lat]) => [lon, lat, h]);
  const corners = [0, v.nx - 1, v.nx + v.ny - 2, 2 * v.nx + v.ny - 3].map((i) => ring[i]!);
  return [
    { positions: [...at(0), ring[0]![0], ring[0]![1], 0], color },
    { positions: [...at(top), ring[0]![0], ring[0]![1], top], color },
    ...corners.map(([lon, lat]) => ({ positions: [lon, lat, 0, lon, lat, top], color })),
  ];
}

/** Outline of the domain, drawn only for WRF volumes (a GFS volume is just a data box). */
export function createDomainLayer(): GlobeLayer {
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
    const v = ctx.data.volume;
    if (!ctx.showDomain || !v) return;
    primitive = addPolylinePrimitive(ctx.C, ctx.viewer, domainBox(v, ctx.exaggeration), 2);
  };

  return { build, update: build, dispose: remove };
}
