import { createCloudsLayer } from "./clouds";
import { createLightningLayer, createRainbowLayer } from "./effects";
import { createHeatmapLayer } from "./heatmap";
import { createRainLayer } from "./rain";
import { createWindLayer } from "./wind";

/** All data layers in draw order. Each owns its own Cesium objects. */
export function createLayers() {
  const heatmap = createHeatmapLayer();
  return {
    heatmap,
    all: [
      createCloudsLayer(),
      createWindLayer(),
      heatmap,
      createRainLayer(),
      createLightningLayer(),
      createRainbowLayer(),
    ],
  };
}
