import { cellsToCanvas, field3 } from "@/components/globe/volume-math";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
  SliceAxis,
} from "@/components/globe/types";
import { cloudAlpha } from "@/components/globe/layers/clouds";
import type { Volume } from "@/lib/volume";

/** Index along an axis of the grid row/column nearest to a coordinate. */
export function nearestIndex(lo: number, hi: number, n: number, value: number): number {
  if (n <= 1 || hi === lo) return 0;
  return Math.max(0, Math.min(n - 1, Math.round(((value - lo) / (hi - lo)) * (n - 1))));
}

/** Cells of the vertical section: x along the line, y up through the levels. Cloud is white, rain
 *  blue, and humid clear air a faint tint. Cells under the ground stay transparent. */
export function sliceCells(v: Volume, axis: SliceAxis, center: { lon: number; lat: number }) {
  const [w, s, e, n] = v.header.grid.bbox;
  const water = field3(v, "cloud_water");
  const ice = field3(v, "cloud_ice");
  const frac = field3(v, "cloud_fraction");
  const rain = field3(v, "rain");
  const rh = field3(v, "rh");
  const along = axis === "we" ? v.nx : v.ny;
  const fixed =
    axis === "we" ? nearestIndex(s, n, v.ny, center.lat) : nearestIndex(w, e, v.nx, center.lon);
  const per = v.nx * v.ny;
  const cells = new Uint8ClampedArray(along * v.nz * 4);
  for (let k = 0; k < v.nz; k++) {
    for (let a = 0; a < along; a++) {
      const i = axis === "we" ? fixed * v.nx + a : a * v.nx + fixed;
      const at = k * per + i;
      const probe = rh?.[at] ?? NaN;
      if (Number.isNaN(probe)) continue; // below ground
      const q = (water?.[at] || 0) + (ice?.[at] || 0);
      const cloud = cloudAlpha(q, frac?.[at] || 0);
      const r = rain?.[at] || 0;
      const rainA = Math.min(0.9, r * 4);
      const humid = Math.max(0, (probe - 70) / 30) * 0.18;
      let rgba: [number, number, number, number];
      if (rainA > cloud && rainA > 0.05) rgba = [110, 180, 255, Math.round(rainA * 255)];
      else if (cloud > 0.03) rgba = [255, 255, 255, Math.round(cloud * 255)];
      else rgba = [150, 200, 255, Math.round(humid * 255)];
      cells.set(rgba, (k * along + a) * 4);
    }
  }
  return { along, cells };
}

/** A vertical curtain through the focal point, west-east or south-north, showing the same cloud,
 *  rain and humidity fields as a cross-section. */
export function createSliceLayer(): GlobeLayer {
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
    const { C, viewer, data, center, sliceAxis, exaggeration } = ctx;
    remove(viewer);
    const v = data.volume;
    if (!ctx.toggles.slice || !v) return;
    const [w, s, e, n] = v.header.grid.bbox;
    const { along, cells } = sliceCells(v, sliceAxis, center);
    const fixedLat = sliceAxis === "we" ? nearestSample(s, n, v.ny, center.lat) : 0;
    const fixedLon = sliceAxis === "sn" ? nearestSample(w, e, v.nx, center.lon) : 0;
    const coords: number[] = [];
    for (let a = 0; a < along; a++) {
      const t = along > 1 ? a / (along - 1) : 0;
      if (sliceAxis === "we") coords.push(w + (e - w) * t, fixedLat);
      else coords.push(fixedLon, s + (n - s) * t);
    }
    const top = v.header.levels_m[v.nz - 1]! * exaggeration;
    primitive = new C.Primitive({
      geometryInstances: new C.GeometryInstance({
        geometry: new C.WallGeometry({
          positions: C.Cartesian3.fromDegreesArray(coords),
          minimumHeights: new Array(along).fill(0),
          maximumHeights: new Array(along).fill(top),
          vertexFormat: C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat,
        }),
      }),
      appearance: new C.MaterialAppearance({
        materialSupport: C.MaterialAppearance.MaterialSupport.TEXTURED,
        translucent: true,
        closed: false,
        material: C.Material.fromType("Image", {
          image: cellsToCanvas(along, v.nz, cells),
        }),
      }),
      asynchronous: false,
    });
    viewer.scene.primitives.add(primitive);
  };

  return { build, update: build, dispose: remove };
}

function nearestSample(lo: number, hi: number, n: number, value: number): number {
  const i = nearestIndex(lo, hi, n, value);
  return n > 1 ? lo + ((hi - lo) * i) / (n - 1) : lo;
}
