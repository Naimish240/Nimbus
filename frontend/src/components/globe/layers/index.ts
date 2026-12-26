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
import { createVolumetricLayer } from "./volumetric";
import { createWindLayer } from "./wind";

/** A layer that only draws while `skip()` is false, and clears itself otherwise. */
function unless(skip: () => boolean, layer: GlobeLayer): GlobeLayer {
  const run = (ctx: Parameters<GlobeLayer["build"]>[0]) => {
    if (skip()) layer.dispose(ctx.viewer);
    else layer.build(ctx);
  };
  return {
    build: run,
    update: run,
    dispose: (v) => layer.dispose(v),
    animates: () => layer.animates?.() ?? false,
  };
}

/** All layers in draw order. Each owns its own Cesium objects. The volumetric layer ray-marches
 *  clouds and precipitation; the stacked cloud sheets and rain columns are its fallback for
 *  volumes it cannot draw (polar projections, uneven levels, WebGL 1). */
export function createLayers() {
  const heatmap = createHeatmapLayer();
  const volumetric = createVolumetricLayer();
  const fallback = () => volumetric.active;

  const fx =
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("fx");

  const effects: GlobeLayer[] =
    fx === "classic"
      ? [createClassicLightningLayer(), createClassicRainbowLayer()]
      : fx === "rewrite"
        ? [createLightningLayer(), createRainbowLayer()]
        : [
            createStormLayer((flashes) => {
              volumetric.activeFlashes = flashes;
            }),
            // The rainbow is optical, drawn in the volume shader from sunlit rain (owner,
            // 2026-11-16: "make it optical and physics grounded"). ?fx=arch shows the S10 arch
            // instead, for comparison; it also stands in when there is no volume to march.
            ...(fx === "arch" ? [createArchLayer()] : [unless(fallback, createArchLayer())]),
          ];

  return {
    heatmap,
    volumetric,
    all: [
      heatmap,
      volumetric,
      unless(fallback, createCloudsLayer()),
      unless(fallback, createRainLayer()),
      createWindLayer(),
      createSliceLayer(),
      createDomainLayer(),
      ...effects,
    ],
  };
}
