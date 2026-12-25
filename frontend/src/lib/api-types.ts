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
  /** How far back each seed's cycles are available (GFS 9 days, IFS 3). */
  max_age_days_by_seed?: Partial<Record<WrfSeed, number>>;
  /** Target grid spacings (m) the owner can pick; coarser domains are added around by the server. */
  target_dx_m?: number[];
  /** Smallest and largest target area side, km. */
  target_size_km?: [number, number];
  default_target?: { dx_m: number; size_km: number };
}

export type WrfProjection = "auto" | "lambert" | "mercator" | "polar";
export type WrfSeed = "gfs" | "ifs";

export interface WrfJob {
  id: string;
  label: string | null;
  name?: string | null;
  projection?: WrfProjection;
  /** What "auto" resolved to. */
  projection_used?: Exclude<WrfProjection, "auto"> | null;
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
  /** The OUTERMOST domain's spacing. */
  grid_dx_m: number | null;
  e_we: number | null;
  e_sn: number | null;
  /** The grid the owner asked for (newer runs, when the server reports it). */
  target_dx_m?: number | null;
  target_size_km?: number | null;
  created: string | null;
  started: string | null;
  finished: string | null;
}

/** A completed run, selectable as a forecast source. */
export interface WrfRun extends WrfJob {
  valid_times: string[];
  bbox: [number, number, number, number];
  /** The first nested domain, when the run has one (older clients; see `levels`). */
  nest?: { bbox: [number, number, number, number]; dx_m?: number };
  /** Every domain, outermost (d01) first. */
  levels?: WrfLevel[];
}

export interface WrfLevel {
  domain: "d01" | "d02" | "d03";
  bbox: [number, number, number, number];
  dx_m?: number | null;
}

/** GET /wrf/plan: what a run would be before it is submitted. Domains are outermost first. */
export interface WrfPlanDomain {
  level: number;
  dx_m: number;
  points: number;
  size_km: number;
  ratio: number;
  cumulus: boolean;
}
export interface WrfPlan {
  domains: WrfPlanDomain[];
  estimated_minutes: number;
  errors: string[];
  projection_used: Exclude<WrfProjection, "auto">;
}

export interface WrfSubmit {
  label?: string;
  name?: string;
  projection?: WrfProjection;
  seed_model?: WrfSeed;
  physics_suite: string;
  center_lat: number;
  center_lon: number;
  /** The grid the owner wants; the server adds coarser domains around it. */
  target_dx_m: number;
  target_size_km: number;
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
export interface WrfDailyLocation {
  center_lat: number;
  center_lon: number;
  set_at: string;
  hours?: number;
  projection?: WrfProjection;
  seed_model?: WrfSeed;
  name_prefix?: string | null;
  target_dx_m?: number;
  target_size_km?: number;
}

export interface WrfDaily {
  location: WrfDailyLocation | null;
  hours: number;
  cycle_hour: number;
  runs: WrfJob[];
}

/** Where one hour of the point forecast came from: the daily WRF run's 2 km nest (d02) or 6 km
 *  parent (d01), or GFS 0.25 deg. */
export type PointSource = "d03" | "d02" | "d01" | "gfs" | "ifs";

export interface PointHour {
  time: string;
  source: PointSource;
  run_id: string | null;
  /** Name of the run the hour came from. */
  run_name?: string | null;
  /** E.g. "WRF 2 km · Delhi". */
  label?: string;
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

/** GET /forecasts/point: the forecast at one place, hourly plus every output time of a WRF run. */
export interface PointForecast {
  lat: number;
  lon: number;
  /** The source asked for: auto, gfs, ifs or wrf:<run id>. */
  source?: string;
  gfs_init_time: string | null;
  /** Cycle of the global model used (GFS, or IFS for source=ifs). */
  init_time?: string | null;
  sources: Record<PointSource, string>;
  hours: PointHour[];
}

/** GET /status: what the server is doing right now. Times are ISO UTC or null. */
export interface WrfQueueItem {
  id: string;
  name: string | null;
  status: WrfStatus;
  progress: number | null;
  started: string | null;
  created?: string | null;
  finished?: string | null;
}

export interface ServerStatus {
  gfs: {
    target_cycle: string | null;
    hours_on_disk: number;
    hours_total: number;
    complete: boolean;
    serving_cycle: string | null;
    last_check: string | null;
    next_check: string | null;
  };
  ifs: { latest_cycle: string | null; files: number; complete: boolean };
  geog: { ready: boolean; missing: string[] };
  wrf: {
    active: WrfQueueItem[];
    queued: WrfQueueItem[];
    last_finished: WrfQueueItem | null;
  };
  server_time: string;
}

// ── Best spots nearby (GET /alerts/nearby) ─────────────────────────────────

export interface NearbySpot {
  type: "rainbow" | "lightning" | "sunrise" | "sunset" | "valley_fog" | "cloud_sea" | "stars";
  /** Scores 0-100: the best at the spot, and the best at the place asked about. */
  score: number;
  here: number;
  time: string;
  lat: number;
  lon: number;
  distance_km: number;
  direction: string;
}

export interface NearbyResponse {
  /** False where no WRF run covers the place. */
  covered: boolean;
  radius_km: number;
  spots: NearbySpot[];
}
