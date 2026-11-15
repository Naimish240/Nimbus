import type { LatLon, ProfileResponse, SoundingPoint } from "@/lib/api-types";
import { podFromVolume } from "@/lib/phenomena";
import type { Volume } from "@/lib/volume";

function layerName(altKm: number): string {
  if (altKm < 12) return "Troposphere";
  if (altKm < 14) return "Tropopause";
  return "Stratosphere";
}

/** Index of the grid column nearest to a point, by the volume's own lat/lon fields. */
export function nearestColumn(
  v: Volume,
  point: LatLon,
): { x: number; y: number; lat: number; lon: number } {
  const lat = v.fields["lat"]!.toFloat32();
  const lon = v.fields["lon"]!.toFloat32();
  const cos = Math.cos((point.lat * Math.PI) / 180);
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < lat.length; i++) {
    const d = (lat[i]! - point.lat) ** 2 + ((lon[i]! - point.lon) * cos) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return { x: best % v.nx, y: Math.floor(best / v.nx), lat: lat[best]!, lon: lon[best]! };
}

const round = (n: number, d = 1) => Number(n.toFixed(d));

/**
 * A point profile from a volume column, for sources that have no /profile endpoint (WRF runs).
 * Surface fields, a sounding by height, and lightning and rainbow scores diagnosed from the
 * column (CAPE is estimated from it). There is no visibility.
 */
export function profileFromVolume(v: Volume, point: LatLon, model = "wrf"): ProfileResponse {
  const col = nearestColumn(v, point);
  const i2 = v.index2(col.y, col.x);
  const f2 = (name: string) => {
    const f = v.fields[name];
    const x = f ? f.value(i2) : NaN;
    return Number.isNaN(x) ? undefined : x;
  };
  const surface: ProfileResponse["surface"] = {};
  const set = <K extends keyof ProfileResponse["surface"]>(
    k: K,
    x: number | undefined,
    scale = 1,
  ) => {
    if (x !== undefined) surface[k] = round(x * scale, 2) as ProfileResponse["surface"][K];
  };
  set("t2m", f2("t2"));
  set("rh", f2("rh2"));
  set("u10", f2("u10"));
  set("v10", f2("v10"));
  set("precip", f2("precip_rate"));
  set("clouds", f2("cloud_cover"), 100);

  const t = v.fields["temp"];
  const rh = v.fields["rh"];
  const u = v.fields["u"];
  const w = v.fields["v"];
  const sounding: SoundingPoint[] = [];
  for (let k = 0; k < v.nz; k++) {
    const i3 = v.index3(k, col.y, col.x);
    const temp = t ? t.value(i3) : NaN;
    if (Number.isNaN(temp)) continue; // below the model ground
    const altKm = v.header.levels_m[k]! / 1000;
    const uu = u ? u.value(i3) : NaN;
    const vv = w ? w.value(i3) : NaN;
    const hasWind = !Number.isNaN(uu) && !Number.isNaN(vv);
    const humidity = rh ? rh.value(i3) : NaN;
    sounding.push({
      alt_km: altKm,
      alt_mi: round(altKm * 0.621371, 2),
      pressure_hpa: null,
      temp_c: round(temp),
      rh: Number.isNaN(humidity) ? null : round(humidity),
      wind_speed_kmh: hasWind ? round(Math.hypot(uu, vv) * 3.6) : null,
      wind_dir_deg: hasWind
        ? Math.round(((Math.atan2(-uu, -vv) * 180) / Math.PI + 360) % 360)
        : null,
      layer: layerName(altKm),
    });
  }
  const pod = podFromVolume(v, point.lat, point.lon);
  return {
    model: model as ProfileResponse["model"],
    lat: point.lat,
    lon: point.lon,
    target_time: v.header.valid_time,
    init_time: v.header.init_time,
    valid_time: v.header.valid_time,
    nearest_grid: { lat: round(col.lat, 4), lon: round(col.lon, 4) },
    surface,
    ...(pod ? { pod } : {}),
    sounding,
  };
}
