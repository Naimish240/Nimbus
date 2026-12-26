/* eslint-disable @typescript-eslint/no-explicit-any -- Cesium is loaded from a CDN at runtime and ships no bundled types here */
import type { SurfaceFields } from "@/lib/fields";
import type { StrikeSite } from "@/lib/phenomena";
import type { StormCell } from "@/lib/storm";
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

/** The stormy area to scatter lightning strokes over (the S10 renderer). */
export interface StormInput {
  /** Forecast columns that score a thunderstorm; empty without a volume. */
  cells: StormCell[];
  pin: { lat: number; lon: number };
  /** The pin's own lightning score, used when there are no cells. */
  pinPod: number;
}

/** The rainbow to draw: the 42° cone around the antisolar direction of an observer at the pin. */
export interface RainbowDraw {
  antisolarAzimuth: number;
  sunElevation: number;
  /** Distance from the observer at which the bow is drawn (the rain it appears in), metres. */
  rangeM: number;
  /** False for a preview the forecast does not support; drawn fainter, without a secondary bow. */
  forecast: boolean;
}

/** The weather the scene draws: a 3D volume when there is one, and the surface fields for heatmaps. */
export interface SceneData {
  volume: Volume | null;
  /** A volume drawn inside `volume` where it covers it (a WRF run inside GFS, or a WRF run's
   *  ~2 km nest inside its parent), and a second one inside that (the run's ~2 km nest). */
  volumeNest?: Volume | null;
  volumeNest2?: Volume | null;
  surface: SurfaceFields | null;
}

/** Everything a layer needs to build itself; assembled fresh for each rebuild. */
export interface LayerContext {
  C: Cesium;
  viewer: CesiumViewer;
  center: { lon: number; lat: number };
  toggles: LayerToggles;
  data: SceneData;
  heatmapIntensity: number;
  /** Vertical exaggeration applied to terrain; layers multiply heights by it. */
  exaggeration: number;
  sliceAxis: SliceAxis;
  /** Stormy area to scatter strokes over, or null when lightning is hidden. */
  storm: StormInput | null;
  /** Lightning strike sites to draw (empty when hidden or none). */
  lightning: StrikeSite[];
  /** Rainbow to draw, or null. */
  rainbow: RainbowDraw | null;
  /** Draw the outline of the data domain (WRF runs). */
  showDomain: boolean;
  /** Current scene time (for sun position, dynamic atmospheric lighting, and cloud scattering). */
  time?: Date | undefined;
  /** Precipitation intensity multiplier: 0 = off, 1 = normal, >1 = heavy/simulated. */
  precipIntensity?: number | undefined;
  /** Whether precipitation falls as snow rather than liquid rain. */
  isSnow?: boolean | undefined;
  /** Fog density (e.g. 0.0001 clear, 0.0004 mist, 0.002 dense radiation fog). */
  fogDensity?: number | undefined;
}

/** One visual layer of the 3D scene. `build` and `update` are idempotent: they remove what the
 *  layer drew before and draw it again from the context. `dispose` removes it for good. */
export interface GlobeLayer {
  build(ctx: LayerContext): void;
  update(ctx: LayerContext): void;
  dispose(viewer: CesiumViewer): void;
  /** True while what this layer draws moves by itself, so frames must keep coming. */
  animates?(): boolean;
}
