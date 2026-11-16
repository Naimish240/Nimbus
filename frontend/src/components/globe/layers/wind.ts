import { field3 } from "@/components/globe/volume-math";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
  SceneData,
} from "@/components/globe/types";
import type { Volume } from "@/lib/volume";

/**
 * Wind as the app first drew it (before the workplan): a 16 x 16 field of solid arrows over
 * ~50 km around the pin, drifting downwind, coloured by speed. They fly ARROW_AGL_M above the
 * ground, under the cloud base, so from the ground they read as the wind around you.
 *
 * The arrows are opaque: an opaque polyline writes depth, so the volumetric clouds (which march
 * up to the scene depth) are drawn in front of an arrow only when the cloud really is in front.
 */
export const GRID = 16;
export const SPAN_DEG = 0.45;
export const ARROW_AGL_M = 180;
const MIN_SPEED = 0.4;

/** Arrow colour by wind speed (m/s), as before. */
export function windColor(speed: number): string {
  if (speed > 15) return "#f43f5e";
  if (speed > 10) return "#facc15";
  if (speed > 5) return "#38bdf8";
  return "#34d399";
}

const inside = (v: Volume, lon: number, lat: number) => {
  const [w, s, e, n] = v.header.grid.bbox;
  return lon >= w && lon <= e && lat >= s && lat <= n;
};

/** The finest volume covering a place: the WRF 2 km nest, then 6 km, then the parent. */
export function finestVolume(data: SceneData, lon: number, lat: number): Volume | null {
  for (const v of [data.volumeNest2, data.volumeNest, data.volume]) {
    if (v && inside(v, lon, lat)) return v;
  }
  return data.volume ?? null;
}

interface Column {
  x: number;
  y: number;
}

/** Nearest grid column to a place, by the volume's lat/lon fields. */
function nearest(lat2: Float32Array, lon2: Float32Array, lon: number, lat: number): number {
  const cos = Math.cos((lat * Math.PI) / 180);
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < lat2.length; i++) {
    const d = (lat2[i]! - lat) ** 2 + ((lon2[i]! - lon) * cos) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * Wind (u, v in m/s) at `agl` metres above the model ground of a column: interpolated between
 * the volume's height levels, skipping levels under ground; the 10 m wind when the column has no
 * level above ground below that height.
 */
export function windAt(v: Volume, col: Column, agl: number): [number, number] | null {
  const i2 = v.index2(col.y, col.x);
  const ground = v.fields["terrain"]?.value(i2) ?? 0;
  const target = ground + agl;
  const u = field3(v, "u");
  const w = field3(v, "v");
  const u10 = v.fields["u10"]?.value(i2);
  const v10 = v.fields["v10"]?.value(i2);
  const surface: [number, number] | null =
    u10 !== undefined && v10 !== undefined && !Number.isNaN(u10) && !Number.isNaN(v10)
      ? [u10, v10]
      : null;
  if (!u || !w) return surface;
  const levels = v.header.levels_m;
  // Lowest level above ground with data, and the one at or above the target height.
  let below: { z: number; h: number; uv: [number, number] } | null = surface
    ? { z: -1, h: ground + 10, uv: surface }
    : null;
  for (let k = 0; k < levels.length; k++) {
    const h = levels[k]!;
    if (h <= ground) continue;
    const i3 = v.index3(k, col.y, col.x);
    const uv: [number, number] = [u[i3]!, w[i3]!];
    if (Number.isNaN(uv[0]) || Number.isNaN(uv[1])) continue;
    if (h >= target) {
      if (!below || below.h >= h) return uv;
      const f = (target - below.h) / (h - below.h);
      return [below.uv[0] + (uv[0] - below.uv[0]) * f, below.uv[1] + (uv[1] - below.uv[1]) * f];
    }
    below = { z: k, h, uv };
  }
  return below?.uv ?? null;
}

export interface ArrowSpec {
  lon: number;
  lat: number;
  u: number;
  v: number;
  speed: number;
  /** Model ground height (m), used until the real terrain tile under the arrow is loaded. */
  ground: number;
  /** Phase offset of the drift animation. */
  seed: number;
}

/** The arrow field around a centre (calm cells are left out). */
export function windField(data: SceneData, center: { lon: number; lat: number }): ArrowSpec[] {
  const out: ArrowSpec[] = [];
  const cache = new Map<Volume, { lat: Float32Array; lon: Float32Array }>();
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const lon = center.lon - SPAN_DEG / 2 + (i / (GRID - 1)) * SPAN_DEG;
      const lat = center.lat - SPAN_DEG / 2 + (j / (GRID - 1)) * SPAN_DEG;
      const vol = finestVolume(data, lon, lat);
      if (!vol || !vol.fields["lat"] || !vol.fields["lon"]) continue;
      let ll = cache.get(vol);
      if (!ll) {
        ll = { lat: vol.fields["lat"].toFloat32(), lon: vol.fields["lon"].toFloat32() };
        cache.set(vol, ll);
      }
      const idx = nearest(ll.lat, ll.lon, lon, lat);
      const col = { x: idx % vol.nx, y: Math.floor(idx / vol.nx) };
      const uv = windAt(vol, col, ARROW_AGL_M);
      if (!uv) continue;
      const speed = Math.hypot(uv[0], uv[1]);
      if (!(speed >= MIN_SPEED)) continue;
      const ground = vol.fields["terrain"]?.value(vol.index2(col.y, col.x)) ?? 0;
      out.push({
        lon,
        lat,
        u: uv[0],
        v: uv[1],
        speed,
        ground: Number.isNaN(ground) ? 0 : ground,
        seed: (i * 13 + j * 29) * 0.08,
      });
    }
  }
  return out;
}

export function createWindLayer(): GlobeLayer {
  let entities: CesiumEntity[] = [];
  let key = "";

  const remove = (viewer: CesiumViewer) => {
    for (const e of entities) {
      try {
        viewer.entities.remove(e);
      } catch {
        /* viewer already torn down */
      }
    }
    entities = [];
    key = "";
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer, data, center } = ctx;
    if (!ctx.toggles.wind || !data.volume) {
      remove(viewer);
      return;
    }
    // Rebuild only when what the arrows show changes (update() runs on every scene change).
    const next = [
      center.lon.toFixed(4),
      center.lat.toFixed(4),
      ctx.exaggeration,
      data.volume.header.valid_time,
      data.volume.header.source,
      data.volumeNest?.header.valid_time ?? "",
      data.volumeNest2?.header.valid_time ?? "",
    ].join("|");
    if (next === key && entities.length) return;
    remove(viewer);
    key = next;

    for (const a of windField(data, center)) {
      const dir = Math.atan2(a.v, a.u);
      const len = Math.max(0.025, Math.min(0.06, a.speed * 0.004)); // degrees, as before
      const rate = 0.18 + a.speed * 0.025;
      const ground = viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(a.lon, a.lat));
      // Terrain tiles may not be loaded yet: fall back to the model ground under the arrow.
      const h = ((ground ?? a.ground) + ARROW_AGL_M) * ctx.exaggeration;
      const cosLat = Math.cos((a.lat * Math.PI) / 180);
      const dLon = (Math.cos(dir) / cosLat) * len;
      const dLat = Math.sin(dir) * len;
      entities.push(
        viewer.entities.add({
          polyline: {
            positions: new C.CallbackProperty(() => {
              const t = ((performance.now() / 1000) * rate + a.seed) % 1.0;
              const headLon = a.lon + dLon * (t - 0.5);
              const headLat = a.lat + dLat * (t - 0.5);
              return C.Cartesian3.fromDegreesArrayHeights([
                headLon - dLon * 0.6,
                headLat - dLat * 0.6,
                h,
                headLon,
                headLat,
                h,
              ]);
            }, false),
            width: 7.0,
            material: new C.PolylineArrowMaterialProperty(
              C.Color.fromCssColorString(windColor(a.speed)),
            ),
          },
        }),
      );
    }
  };

  return { build, update: build, dispose: remove };
}
