import { cellsToCanvas, field3 } from "@/components/globe/volume-math";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";
import type { Volume } from "@/lib/volume";

/** Opacity of a cloud cell from its condensate (g/kg) and cloud fraction. */
export function cloudAlpha(condensate: number, fraction: number): number {
  const fromWater = 1 - Math.exp(-condensate * 3);
  return Math.min(0.88, Math.max(fromWater, fraction * 0.5));
}

/** One RGBA cell grid per level: white cloud, bluer where it is mostly ice. Null for clear levels. */
export function cloudLevelCells(v: Volume): (Uint8ClampedArray | null)[] {
  const water = field3(v, "cloud_water");
  const ice = field3(v, "cloud_ice");
  const frac = field3(v, "cloud_fraction");
  if (!water && !ice) return [];
  const per = v.nx * v.ny;
  const out: (Uint8ClampedArray | null)[] = [];
  for (let k = 0; k < v.nz; k++) {
    const cells = new Uint8ClampedArray(per * 4);
    let any = false;
    for (let i = 0; i < per; i++) {
      const q = (water?.[k * per + i] || 0) + (ice?.[k * per + i] || 0);
      const a = cloudAlpha(q, frac?.[k * per + i] || 0);
      if (a < 0.03) continue;
      any = true;
      const iceShare = q > 0 ? (ice?.[k * per + i] || 0) / q : 0;
      cells.set([255 - 30 * iceShare, 255 - 12 * iceShare, 255, Math.round(a * 255)], i * 4);
    }
    out.push(any ? cells : null);
  }
  return out;
}

/** Clouds as one translucent textured sheet per height level, opacity from the cloud water and ice
 *  in the volume. */
export function createCloudsLayer(): GlobeLayer {
  let primitives: CesiumEntity[] = [];

  const remove = (viewer: CesiumViewer) => {
    for (const p of primitives) {
      try {
        viewer.scene.primitives.remove(p);
      } catch {
        /* viewer already torn down */
      }
    }
    primitives = [];
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer, data, exaggeration } = ctx;
    remove(viewer);
    const v = data.volume;
    if (!ctx.toggles.clouds || !v) return;
    const [w, s, e, n] = v.header.grid.bbox;
    const rectangle = C.Rectangle.fromDegrees(w, s, e, n);
    const levels = cloudLevelCells(v);
    levels.forEach((cells, k) => {
      if (!cells) return;
      const canvas = cellsToCanvas(v.nx, v.ny, cells);
      const primitive = new C.Primitive({
        geometryInstances: new C.GeometryInstance({
          geometry: new C.RectangleGeometry({
            rectangle,
            height: v.header.levels_m[k]! * exaggeration,
            vertexFormat: C.EllipsoidSurfaceAppearance.VERTEX_FORMAT,
          }),
        }),
        appearance: new C.EllipsoidSurfaceAppearance({
          aboveGround: false,
          translucent: true,
          material: C.Material.fromType("Image", { image: canvas }),
        }),
        asynchronous: false,
      });
      viewer.scene.primitives.add(primitive);
      primitives.push(primitive);
    });
  };

  return { build, update: build, dispose: remove };
}
