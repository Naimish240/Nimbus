/** Shapes returned by the Nimbus backend (see backend/routes/forecasts.py). */

export type ForecastModel = "gfs" | "ifs";

export interface GridPoint {
  lat: number;
  lon: number;
  t2m: number;
  u10: number;
  v10: number;
  rh: number;
  precip: number;
  clouds: number;
  t_atm: number | null;
  t_soil: number | null;
  is_ocean: boolean;
  sst: number | null;
  cape: number;
  visibility_km: number;
  thunder: boolean;
  pod_lightning: number;
  pod_rainbow: number;
  antisolar_azimuth: number;
  sun_elevation: number;
}

export interface WindLevelGrid {
  hpa: number;
  u: number[][];
  v: number[][];
}

export interface GridResponse {
  model: ForecastModel;
  region: string;
  init_time: string;
  valid_time: string;
  lats: number[];
  lons: number[];
  wind_levels: WindLevelGrid[];
  data: GridPoint[];
}

export interface SoundingPoint {
  alt_km: number;
  alt_mi: number;
  pressure_hpa: number | null;
  temp_c: number;
  rh?: number | null;
  wind_speed_kmh?: number | null;
  wind_dir_deg?: number | null;
  layer: string;
}

export interface SurfaceObs {
  t2m?: number;
  rh?: number;
  u10?: number;
  v10?: number;
  precip?: number;
  clouds?: number;
  visibility_km?: number;
  cape?: number;
}

export interface LightningPod {
  pod: number;
  level: string;
  cape_jkg: number;
  precip_mmh: number;
  clouds_pct: number;
}

export interface RainbowPod {
  pod: number;
  level: string;
  sun_elevation_deg: number;
  sun_azimuth_deg: number;
  antisolar_azimuth_deg: number;
  direction_label: string;
}

export interface ProfileResponse {
  model: ForecastModel;
  lat: number;
  lon: number;
  target_time: string;
  init_time: string;
  valid_time: string;
  nearest_grid: { lat: number; lon: number } | null;
  surface: SurfaceObs;
  pod: { lightning: LightningPod; rainbow: RainbowPod };
  sounding: SoundingPoint[];
}

export interface TimesResponse {
  model: ForecastModel;
  init_time: string;
  complete: boolean;
  valid_times: string[];
  volume_valid_times: string[];
}

export interface LatLon {
  lat: number;
  lon: number;
}
