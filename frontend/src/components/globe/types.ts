/* eslint-disable @typescript-eslint/no-explicit-any -- Cesium is loaded from a CDN at runtime and ships no bundled types here */
import type { SurfaceFields } from "@/lib/fields";
import type { Volume } from "@/lib/volume";

export type Cesium = any;
export type CesiumViewer = any;
export type CesiumEntity = any;

export type LayerToggles = {
  clouds: boolean;
  rain: boolean;
  temp: boolean;
  humidity: boolean;
  wind: boolean;
  slice: boolean;
  roads: boolean;
};

export const defaultLayerToggles: LayerToggles = {
  clouds: true,
  rain: true,
  temp: false,
  humidity: false,
  wind: true,
  slice: false,
  roads: false,
};

export type SliceAxis = "we" | "sn";

export type WeatherFeature = { kind: string; distance: string; value: string; movement: string };

/** Values at the focal point, from its point profile. Only the illustrative effects use them. */
export interface PointWeather {
  thunder: boolean;
  lightningPoD: number;
  rainbowPoD: number;
  antisolarAzimuth: number;
  sunElevation: number;
}

/** The weather the scene draws: a 3D volume when there is one, and the surface fields for heatmaps. */
export interface SceneData {
  volume: Volume | null;
  surface: SurfaceFields | null;
}

/** Everything a layer needs to build itself; assembled fresh for each rebuild. */
export interface LayerContext {
  C: Cesium;
  viewer: CesiumViewer;
  center: { lon: number; lat: number };
  toggles: LayerToggles;
  data: SceneData;
  point: PointWeather | null;
  heatmapIntensity: number;
  /** Vertical exaggeration applied to terrain; layers multiply heights by it. */
  exaggeration: number;
  sliceAxis: SliceAxis;
  showLightning: boolean;
  showRainbow: boolean;
  /** Draw the outline of the data domain (WRF runs). */
  showDomain: boolean;
}

/** One visual layer of the 3D scene. `build` and `update` are idempotent: they remove what the
 *  layer drew before and draw it again from the context. `dispose` removes it for good. */
export interface GlobeLayer {
  build(ctx: LayerContext): void;
  update(ctx: LayerContext): void;
  dispose(viewer: CesiumViewer): void;
}
