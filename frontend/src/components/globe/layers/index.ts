import { createCloudsLayer } from "./clouds";
import { createDomainLayer } from "./domain";
import { createLightningLayer, createRainbowLayer } from "./effects";
import { createHeatmapLayer } from "./heatmap";
import { createRainLayer } from "./rain";
import { createSliceLayer } from "./slice";
import { createWindLayer } from "./wind";

/** All layers in draw order. Each owns its own Cesium objects. */
export function createLayers() {
  const heatmap = createHeatmapLayer();
  return {
    heatmap,
    all: [
      heatmap,
      createCloudsLayer(),
      createRainLayer(),
      createWindLayer(),
      createSliceLayer(),
      createDomainLayer(),
      createLightningLayer(),
      createRainbowLayer(),
    ],
  };
}
