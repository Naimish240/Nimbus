import { colorAt, HUMIDITY, PRECIPITATION, TEMPERATURE, type ColorMap } from "@/lib/colormap";
import type { Field2D } from "@/lib/fields";
import { cellsToCanvas } from "@/components/globe/volume-math";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";

/** Colour a field with a ramp. Missing cells, and rain below the ramp's threshold, are transparent. */
export function fieldToCanvas(field: Field2D, map: ColorMap): HTMLCanvasElement {
  const rgba = new Uint8ClampedArray(field.nx * field.ny * 4);
  for (let i = 0; i < field.values.length; i++) {
    const v = field.values[i]!;
    if (Number.isNaN(v) || (map.clearBelow !== undefined && v < map.clearBelow)) continue;
    const [r, g, b] = colorAt(map, v);
    rgba.set([r, g, b, 255], i * 4);
  }
  return cellsToCanvas(field.nx, field.ny, rgba);
}

/** One surface heatmap at a time (rain, temperature or humidity), draped on the terrain. */
export function createHeatmapLayer(): GlobeLayer & { setAlpha(alpha: number): void } {
  let layer: CesiumEntity = null;

  const remove = (viewer: CesiumViewer) => {
    if (!layer) return;
    try {
      viewer.imageryLayers.remove(layer, true);
    } catch {
      /* viewer already torn down */
    }
    layer = null;
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer, toggles, data } = ctx;
    remove(viewer);
    const surface = data.surface;
    if (!surface) return;
    const [field, map] = toggles.rain
      ? [surface.rain, PRECIPITATION]
      : toggles.temp
        ? [surface.temp, TEMPERATURE]
        : toggles.humidity
          ? [surface.humidity, HUMIDITY]
          : [null, null];
    if (!field || !map) return;
    const [w, s, e, n] = field.bbox;
    const canvas = fieldToCanvas(field, map);
    const provider = new C.SingleTileImageryProvider({
      url: canvas.toDataURL("image/png"),
      // Required since Cesium 1.121: the provider is created synchronously, so it cannot read the size.
      tileWidth: canvas.width,
      tileHeight: canvas.height,
      rectangle: C.Rectangle.fromDegrees(w, s, e, n),
    });
    layer = viewer.imageryLayers.addImageryProvider(provider);
    layer.alpha = ctx.heatmapIntensity;
  };

  return {
    build,
    update: build,
    dispose: remove,
    setAlpha(alpha) {
      if (layer) layer.alpha = alpha;
    },
  };
}
