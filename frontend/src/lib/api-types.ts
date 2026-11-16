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

export type WrfStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED" | "EXPIRED";

export interface WrfLimits {
  max_hours: number;
  interval_hours: number;
  dx_m: [number, number];
  points_per_side: [number, number];
  max_points: number;
  max_active: number;
  cycle_hours: number[];
  max_age_days: number;
}

export interface WrfJob {
  id: string;
  label: string | null;
  domain_id: string;
  status: WrfStatus;
  progress: number | null;
  error_msg: string | null;
  seed_model: string;
  physics_suite: string;
  init_time: string;
  start_time: string;
  end_time: string;
  duration_h: number;
  center_lat: number | null;
  center_lon: number | null;
  grid_dx_m: number | null;
  e_we: number | null;
  e_sn: number | null;
  created: string | null;
  started: string | null;
  finished: string | null;
}

/** A completed run, selectable as a forecast source. */
export interface WrfRun extends WrfJob {
  valid_times: string[];
  bbox: [number, number, number, number];
  /** The ~2 km nest over the run's centre, when the run has one. */
  nest?: { bbox: [number, number, number, number]; dx_m?: number };
}

export interface WrfSubmit {
  label?: string;
  physics_suite: string;
  center_lat: number;
  center_lon: number;
  grid_dx_m: number;
  e_we: number;
  e_sn: number;
  start_time: string;
  end_time: string;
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
  /** From the backend for GFS/IFS; diagnosed from the volume column for WRF runs. */
  pod?: { lightning: LightningPod; rainbow: RainbowPod };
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

/** GET /wrf/daily: the owner's standing location for the daily WRF run, and its recent runs. */
export interface WrfDaily {
  location: { center_lat: number; center_lon: number; set_at: string } | null;
  hours: number;
  cycle_hour: number;
  runs: WrfJob[];
}

/** Where one hour of the point forecast came from: the daily WRF run's 2 km nest (d02) or 6 km
 *  parent (d01), or GFS 0.25 deg. */
export type PointSource = "d02" | "d01" | "gfs";

export interface PointHour {
  time: string;
  source: PointSource;
  run_id: string | null;
  /** degC */
  t2: number | null;
  /** % */
  rh2: number | null;
  /** m/s */
  wind_speed: number | null;
  /** degrees, where the wind blows from */
  wind_dir: number | null;
  /** mm/h */
  precip: number | null;
  /** % */
  cloud: number | null;
  /** m */
  vis: number | null;
  /** J/kg */
  cape: number | null;
}

/** GET /forecasts/point: the hourly forecast at one place. */
export interface PointForecast {
  lat: number;
  lon: number;
  gfs_init_time: string | null;
  sources: Record<PointSource, string>;
  hours: PointHour[];
}
