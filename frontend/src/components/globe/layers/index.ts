import type { GlobeLayer } from "@/components/globe/types";
import { createCloudsLayer } from "./clouds";
import { createArchLayer } from "./arch";
import { createDomainLayer } from "./domain";
import { createLightningLayer, createRainbowLayer } from "./effects";
import { createClassicLightningLayer, createClassicRainbowLayer } from "./effects-classic";
import { createHeatmapLayer } from "./heatmap";
import { createRainLayer } from "./rain";
import { createSliceLayer } from "./slice";
import { createStormLayer } from "./storm";
import { createWindLayer } from "./wind";

/** Which lightning and rainbow renderer to use: `?fx=new` (default), `?fx=classic` (the look committed in
 *  c49b061) or `?fx=rewrite` (the physically sized version), so the three can be compared side by side. */
function effectLayers(): GlobeLayer[] {
  const fx = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("fx");
  if (fx === "classic") return [createClassicLightningLayer(), createClassicRainbowLayer()];
  if (fx === "rewrite") return [createLightningLayer(), createRainbowLayer()];
  return [createStormLayer(), createArchLayer()];
}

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
      ...effectLayers(),
    ],
  };
}
