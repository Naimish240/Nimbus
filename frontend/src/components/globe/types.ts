/* eslint-disable @typescript-eslint/no-explicit-any -- Cesium is loaded from a CDN at runtime and ships no bundled types here */
import type { GridPoint, WindLevelGrid } from "@/lib/api-types";

export type Cesium = any;
export type CesiumViewer = any;
export type CesiumEntity = any;

export type LayerToggles = {
  clouds: boolean;
  rain: boolean;
  temp: boolean;
  humidity: boolean;
  wind: boolean;
  visibility: boolean;
  roads: boolean;
};

export const defaultLayerToggles: LayerToggles = {
  clouds: true,
  rain: true,
  temp: false,
  humidity: false,
  wind: true,
  visibility: true,
  roads: false,
};

export type WeatherFeature = { kind: string; distance: string; value: string; movement: string };

/** Atmospheric values at the focal point. Mutated every frame; layers read it live. */
export interface LiveWeather {
  lon: number;
  lat: number;
  alt: number;
  azimuth: number;
  tilt: number;
  temp: number;
  humidity: number;
  precip: number;
  clouds: number;
  vis: number;
  u10: number;
  v10: number;
  thunder: boolean;
  lightningPoD: number;
  rainbowPoD: number;
  antisolarAzimuth: number;
  sunElevation: number;
  phase: number;
}

export interface ForecastGrid {
  data: GridPoint[] | null;
  windLevels: WindLevelGrid[];
  lats: number[];
  lons: number[];
}

/** Everything a layer needs to build itself; assembled fresh for each rebuild. */
export interface LayerContext {
  C: Cesium;
  viewer: CesiumViewer;
  center: { lon: number; lat: number };
  toggles: LayerToggles;
  live: LiveWeather;
  forecast: ForecastGrid;
  heatmapIntensity: number;
  showLightning: boolean;
  showRainbow: boolean;
}

/** One visual layer of the 3D scene. `build` and `update` are idempotent: they remove what the
 *  layer drew before and draw it again from the context. `dispose` removes it for good. */
export interface GlobeLayer {
  build(ctx: LayerContext): void;
  update(ctx: LayerContext): void;
  dispose(viewer: CesiumViewer): void;
}
