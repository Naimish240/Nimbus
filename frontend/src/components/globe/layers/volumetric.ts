import { groundHeight } from "@/components/globe/ground-height";
import { K_CLOUD, K_FRACTION, K_PRECIP } from "@/components/globe/sightline";
import type { CesiumViewer, GlobeLayer, LayerContext } from "@/components/globe/types";
import {
  TERRAIN_MAX,
  TERRAIN_MIN,
  buildVolumeAtlas,
  fitGridMapping,
  uniformLevels,
  type GridMapping,
  type VolumeAtlas,
} from "@/components/globe/volume-texture";
import { field3 } from "@/components/globe/volume-math";
import { isLite } from "@/lib/device-tier";
import type { Volume } from "@/lib/volume";
import {
  NOISE_ATLAS,
  NOISE_SIZE,
  NOISE_TILE,
  NOISE_TILES_PER_ROW,
  cloudNoiseAtlasAsync,
} from "@/components/globe/cloud-noise";
import { flashAlpha, type Stroke } from "@/lib/storm";

/** Volumetric clouds and precipitation, ray-marched through the forecast volume in a
 *  post-process stage, built for the app's main view: standing near the pin and looking around.
 *
 *  What comes from the forecast: where cloud is (cloud fraction, condensate), how dense it is,
 *  where precipitation falls, the model terrain, and the sun position at the forecast's valid
 *  time. What is invented: the shape of the cloud inside each 2–25 km grid cell (noise), the cloud
 *  type picked from height and cover, and the motion of rain.
 *
 *  Why a post-process and not Cesium's VoxelPrimitive: in Cesium 1.121 VoxelPrimitive is
 *  experimental, only reads 3D Tiles voxel tilesets (no public in-memory provider) and does no
 *  lighting. Why the volume's own terrain stops rays at the ground: in this app's 3D mode
 *  (`depthTestAgainstTerrain = false`) the depth texture given to post-process stages does not
 *  hold the globe correctly. It does hold other primitives exactly, and rays stop at those.
 *
 *  Two stages: the march runs at `textureScale` of the screen and writes premultiplied colour plus
 *  opacity (opacity also carries cloud shadow on the ground); a full-resolution composite
 *  upsamples it and lays it over the scene.
 *
 *  O5 additions (2026-11-15):
 *  - Rainbow: an optical effect in the march. For each pixel the angle between the view ray and
 *    the antisolar direction picks the rainbow colour at 40.6°–42.4° (primary) and 50°–53°
 *    (secondary, reversed, with Alexander's dark band between). The brightness scales with the
 *    rain the ray passes through and whether that rain is sunlit. The bow stays a semicircle
 *    (owner's choice): it is cut at the horizon of the observer.
 *  - Lightning: up to MAX_LIGHTNING_LIGHTS active strokes are passed as point lights. At each
 *    march step inside cloud, their contribution (warm white, inverse-square falloff, short-lived)
 *    is added. The storm layer tells the volumetric layer which strokes are flashing. */

export interface VolumeQuality {
  name: "high" | "low" | "lite";
  steps: number;
  lightSteps: number;
  textureScale: number;
  /** Most grid columns kept in the texture; larger grids are strided. */
  maxColumns: number;
  /** Light shafts below broken cloud: a shadow test in clear air every few steps. */
  shafts: boolean;
  /** Finest noise octave (~120 m). */
  fineDetail: boolean;
}

export const QUALITY: Record<VolumeQuality["name"], VolumeQuality> = {
  high: {
    name: "high",
    steps: 112,
    lightSteps: 5,
    textureScale: 0.5,
    maxColumns: 1 << 14,
    shafts: true,
    fineDetail: true,
  },
  low: {
    name: "low",
    steps: 48,
    lightSteps: 3,
    textureScale: 0.33,
    maxColumns: 2500,
    shafts: false,
    fineDetail: false,
  },
  // Cheap phones: fewer steps (the jitter and the upsampling hide them) over fewer pixels.
  lite: {
    name: "lite",
    steps: 40,
    lightSteps: 3,
    textureScale: 0.3,
    maxColumns: 2500,
    shafts: false,
    fineDetail: false,
  },
};

/** Phones and small or low-memory devices get the cheap preset. */
export function detectQuality(): VolumeQuality {
  if (typeof window === "undefined") return QUALITY.high;
  if (isLite()) return QUALITY.lite;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const small = Math.min(window.screen?.width ?? 1e4, window.screen?.height ?? 1e4) < 700;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return coarse || small || (memory !== undefined && memory <= 4) ? QUALITY.low : QUALITY.high;
}

/** Maximum number of lightning point lights in the shader: 2 on phones, 4 on desktop.
 *  Each adds one distance + attenuation term per march step inside cloud, so more is
 *  more expensive but gives better coverage of the stormy area. */
export const MAX_LIGHTNING_LIGHTS = 4;
const MAX_LIGHTNING_LIGHTS_LOW = 2;

function lightCount(q: VolumeQuality): number {
  return q.name === "high" ? MAX_LIGHTNING_LIGHTS : MAX_LIGHTNING_LIGHTS_LOW;
}
/** How far the march reaches. Beyond it, the horizon haze takes over. */
const MAX_DISTANCE_M = 160_000;

const f = (x: number) => x.toFixed(7);

export function marchShader(q: VolumeQuality): string {
  const nLights = lightCount(q);
  return /* glsl */ `
#define MAX_STEPS ${q.steps}
#define LIGHT_STEPS ${q.lightSteps}
#define N_LIGHTS ${nLights}
${q.shafts ? "#define SHAFTS" : ""}
${q.fineDetail ? "#define FINE_DETAIL" : ""}
uniform sampler2D depthTexture;
uniform sampler2D u_atlas;
// Up to two nested volumes drawn inside the parent (for example a WRF run's 6 km domain and its
// ~2 km nest inside GFS). Each is packed like u_atlas and has its own projection.
uniform sampler2D u_atlasN1;
uniform vec4 u_atlasInfoN1;
uniform vec4 u_gridN1;
uniform vec3 u_affIN1;
uniform vec3 u_affJN1;
uniform vec4 u_projN1;
uniform float u_hasNest1;
uniform sampler2D u_atlasN2;
uniform vec4 u_atlasInfoN2;
uniform vec4 u_gridN2;
uniform vec3 u_affIN2;
uniform vec3 u_affJN2;
uniform vec4 u_projN2;
uniform float u_hasNest2;
uniform sampler2D u_noise;     // tileable 3D cloud noise (see cloud-noise.ts)
uniform float u_hasNoise;      // 1 once the noise texture is ready
uniform float u_logDepth;   // 1 when the scene uses a logarithmic depth buffer
uniform vec4 u_atlasInfo;   // width, height, tileW, tileH (pixels)
uniform vec4 u_grid;        // nx, ny, nz, tiles per row
uniform vec4 u_levels;      // z0 (m), dz (m), vertical exaggeration, density multiplier
uniform vec4 u_proj;        // mode, n, lon0 (rad), F
uniform vec3 u_affI;
uniform vec3 u_affJ;
uniform vec3 u_center;      // bounding sphere centre, world
uniform vec4 u_radii;       // bounding sphere radius, inner shell radius, outer shell radius
uniform vec2 u_show;        // clouds, precipitation (0 or 1)
uniform vec3 u_sun;         // unit vector to the sun at the volume's valid time, world
uniform vec3 u_wind;        // upper-level wind direction (east, north) and time (s)
uniform float u_rainbow;    // 1 when the rainbow should be drawn, 0 otherwise
uniform vec2 u_fog;         // x: forced fog amount 0-1 (demo / override), y: fog layer depth (m)
uniform float u_groundFix;  // real ground minus model ground under the camera (m), for fog height
uniform vec2 u_air;         // x: boundary-layer haze multiplier, y: ground radius under the camera (m)
// Lightning point lights: xyz = world position, w = intensity (0 = off).
uniform vec4 u_light0;
uniform vec4 u_light1;
#if N_LIGHTS > 2
uniform vec4 u_light2;
uniform vec4 u_light3;
#endif
in vec2 v_textureCoordinates;

const float PI = 3.14159265;
const float SQRT10 = 3.16227766;
const float WGS84_A = 6378137.0;
const float WGS84_E2 = 0.00669437999014;

// ---------------------------------------------------------------- geometry

vec2 raySphere(vec3 o, vec3 d, float r) {
  float b = dot(o, d);
  float c = dot(o, o) - r * r;
  float h = b * b - c;
  if (h < 0.0) return vec2(1e30, -1e30);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// World (ECEF) -> longitude, geodetic latitude (radians), height above the ellipsoid (m).
vec3 geodetic(vec3 p) {
  float lat = atan(p.z, length(p.xy) * (1.0 - WGS84_E2));
  // Height from the distance to the Earth's centre, less the ellipsoid's radius in that direction.
  // Deriving it from lat turns the few 1e-5 rad that a GPU's atan is off into 100s of metres.
  float r = length(p);
  float s = p.z / r;
  float R = WGS84_A / sqrt(1.0 + WGS84_E2 / (1.0 - WGS84_E2) * s * s);
  return vec3(atan(p.y, p.x), lat, r - R);
}

// Projected (x, y) of a lon/lat for a projection (mode, n, lon0, F).
vec2 projectXY(float lon, float lat, vec4 proj) {
  if (proj.x < 0.5) return vec2(degrees(lon), degrees(lat));
  float dl = mod(lon - proj.z + PI, 2.0 * PI) - PI;
  if (proj.x < 1.5) {
    float rho = proj.w / pow(tan(PI / 4.0 + lat / 2.0), proj.y);
    float th = proj.y * dl;
    return vec2(rho * sin(th), -rho * cos(th));
  }
  if (proj.x < 2.5) return vec2(dl, log(tan(PI / 4.0 + lat / 2.0)));
  // Polar stereographic (mode 3, proj.y = hemisphere sign); matches project() in volume-texture.ts.
  float rhoP = tan(PI / 4.0 - proj.y * lat / 2.0);
  return vec2(rhoP * sin(dl), -proj.y * rhoP * cos(dl));
}

vec2 gridIndex(float lon, float lat) {
  vec2 xy = projectXY(lon, lat, u_proj);
  return vec2(dot(u_affI, vec3(1.0, xy)), dot(u_affJ, vec3(1.0, xy)));
}

// One atlas lookup: tile k (level, or nz for the surface tile) at fractional grid index ij.
vec3 atlasFetch(sampler2D atlas, vec4 info, float cols, vec2 ij, float k) {
  float col = mod(k, cols);
  float row = floor(k / cols);
  vec2 px = vec2(col * info.z, row * info.w) + ij + 1.5;
  return texture(atlas, px / info.xy).rgb;
}

vec3 tileFetch(vec2 ij, float k) {
  return atlasFetch(u_atlas, u_atlasInfo, u_grid.w, ij, k);
}

// A point on the march: geodetic position, grid indices, and how much each nest takes over
// there: 1 well inside it, 0 outside, blended over its last 4 cells. Nest 2 sits inside nest 1.
struct Probe {
  vec3 g;      // lon, lat (rad), physical height (m)
  vec2 ij;
  bool inside; // inside the parent grid, or inside a nest
  vec2 ij1;
  float w1;
  vec2 ij2;
  float w2;
};

float nestWeight(vec2 ij, vec4 grid) {
  float e = min(min(ij.x, ij.y), min(grid.x - 1.0 - ij.x, grid.y - 1.0 - ij.y));
  return smoothstep(0.0, 4.0, e);
}

Probe probe(vec3 p) {
  Probe r;
  r.g = geodetic(p);
  r.g.z /= u_levels.z;
  r.ij = gridIndex(r.g.x, r.g.y);
  r.inside = r.ij.x >= 0.0 && r.ij.y >= 0.0 && r.ij.x <= u_grid.x - 1.0 && r.ij.y <= u_grid.y - 1.0;
  r.w1 = 0.0;
  r.w2 = 0.0;
  if (u_hasNest1 > 0.5) {
    vec2 xy = projectXY(r.g.x, r.g.y, u_projN1);
    r.ij1 = vec2(dot(u_affIN1, vec3(1.0, xy)), dot(u_affJN1, vec3(1.0, xy)));
    r.w1 = nestWeight(r.ij1, u_gridN1);
  }
  if (u_hasNest2 > 0.5 && r.w1 > 0.0) {
    vec2 xy = projectXY(r.g.x, r.g.y, u_projN2);
    r.ij2 = vec2(dot(u_affIN2, vec3(1.0, xy)), dot(u_affJN2, vec3(1.0, xy)));
    r.w2 = nestWeight(r.ij2, u_gridN2);
  }
  r.inside = r.inside || r.w1 > 0.0;
  return r;
}

// Surface tile (terrain in R, 2 m humidity in G), with the nests blended in.
vec2 surfaceTile(Probe r) {
  vec2 t = r.ij.x >= 0.0 && r.ij.y >= 0.0 && r.ij.x <= u_grid.x - 1.0 && r.ij.y <= u_grid.y - 1.0
    ? tileFetch(r.ij, u_grid.z).rg : vec2(0.0);
  if (r.w1 > 0.0) t = mix(t, atlasFetch(u_atlasN1, u_atlasInfoN1, u_gridN1.w, r.ij1, u_gridN1.z).rg, r.w1);
  if (r.w2 > 0.0) t = mix(t, atlasFetch(u_atlasN2, u_atlasInfoN2, u_gridN2.w, r.ij2, u_gridN2.z).rg, r.w2);
  return t;
}

float terrainOf(Probe r) {
  return ${TERRAIN_MIN.toFixed(1)} + surfaceTile(r).x * ${(TERRAIN_MAX - TERRAIN_MIN).toFixed(1)};
}

// 2 m relative humidity (0-1).
float surfaceRH(Probe r) {
  return surfaceTile(r).y * (255.0 / 254.0);
}

vec3 decodeFields(vec3 c) {
  c *= 255.0 / 254.0;
  vec2 s = c.rb * SQRT10;
  return vec3(s.x * s.x, c.g, s.y * s.y);
}

// (condensate g/kg, cloud fraction, precipitation g/kg), trilinear; from the nests where they
// cover the point. All volumes share the height levels.
vec3 gridFields(Probe r) {
  float zi = (r.g.z - u_levels.x) / u_levels.y;
  if (!r.inside || zi < 0.0 || zi > u_grid.z - 1.0) return vec3(0.0);
  float k0 = floor(zi);
  float k1 = min(k0 + 1.0, u_grid.z - 1.0);
  float fz = zi - k0;
  vec3 f = vec3(0.0);
  float edge = min(min(r.ij.x, r.ij.y), min(u_grid.x - 1.0 - r.ij.x, u_grid.y - 1.0 - r.ij.y));
  if (edge > 0.0) {
    // Fade out over the parent's last three cells so the volume has no hard walls at its edges.
    f = decodeFields(mix(tileFetch(r.ij, k0), tileFetch(r.ij, k1), fz)) * smoothstep(0.0, 3.0, edge);
  }
  if (r.w1 > 0.0) {
    vec3 n = decodeFields(mix(atlasFetch(u_atlasN1, u_atlasInfoN1, u_gridN1.w, r.ij1, k0),
                              atlasFetch(u_atlasN1, u_atlasInfoN1, u_gridN1.w, r.ij1, k1), fz));
    f = mix(f, n, r.w1);
  }
  if (r.w2 > 0.0) {
    vec3 n = decodeFields(mix(atlasFetch(u_atlasN2, u_atlasInfoN2, u_gridN2.w, r.ij2, k0),
                              atlasFetch(u_atlasN2, u_atlasInfoN2, u_gridN2.w, r.ij2, k1), fz));
    f = mix(f, n, r.w2);
  }
  return f;
}

// ---------------------------------------------------------------- noise

float hash3(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float valueNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}

// Billowy noise: creases between rounded lobes, the cauliflower look of cumulus.
float billow(vec3 x) {
  return 1.0 - abs(2.0 * valueNoise(x) - 1.0);
}

// Tileable 3D noise from the atlas: R = Perlin-Worley, G/B/A = Worley at three frequencies.
// p is in noise periods (repeats every 1.0).
vec4 noiseTile(vec2 xy, float slice) {
  vec2 o = vec2(mod(slice, ${NOISE_TILES_PER_ROW}.0), floor(slice / ${NOISE_TILES_PER_ROW}.0)) * ${NOISE_TILE}.0 + 1.0 + xy;
  return texture(u_noise, o / ${NOISE_ATLAS}.0);
}

vec4 noise3(vec3 p) {
  vec3 f = fract(p) * ${NOISE_SIZE}.0;
  float z = f.z - 0.5;
  float z0 = floor(z);
  float a = z - z0;
  float s0 = mod(z0 + ${NOISE_SIZE}.0, ${NOISE_SIZE}.0);
  float s1 = mod(z0 + 1.0, ${NOISE_SIZE}.0);
  return mix(noiseTile(f.xy, s0), noiseTile(f.xy, s1), a);
}

// Local metric coordinates in km (east, north, up), anchored to the ground.
vec3 localKm(vec3 g) {
  return vec3(g.x * 6371.0 * cos(g.y), g.y * 6371.0, g.z * 0.001);
}

// Ground fog extinction (per metre). Fog forms where the air at 2 m is close to saturation. Like
// real radiation fog it is a shallow layer (u_fog.y metres, ~200 m) with a soft, uneven top: dense
// inside (visibility down to ~500 m), clear above, so from a hill or a high camera it is a sea of
// fog under a clear sky.
const float FOG_SIGMA = 0.008;
float fogExtinction(Probe r, float agl, vec3 km) {
  float amount = max(smoothstep(0.96, 1.0, surfaceRH(r)), u_fog.x);
  if (amount < 0.01 || agl > 2.0 * u_fog.y) return 0.0;
  // Uneven top: banks rise and dip by a third of the depth over a few km.
  float top = u_fog.y * (0.75 + 0.5 * valueNoise(vec3(km.xy / 3.0, 0.0) + 31.0));
  float body = 1.0 - smoothstep(top * 0.6, top, max(agl, 0.0));
  // Wisps inside, thicker near the ground.
  float n = 0.8 + 0.4 * valueNoise(km / vec3(0.8, 0.8, 0.08) + 17.0);
  return FOG_SIGMA * amount * body * n * mix(1.0, 0.6, clamp(agl / top, 0.0, 1.0));
}

// ---------------------------------------------------------------- cloud model

// Grid-mean extinction, used for the light march (cheap, soft shadows).
float meanExtinction(vec3 h) {
  return u_levels.w * ((h.x * ${f(K_CLOUD)} + h.y * ${f(K_FRACTION)}) * u_show.x + h.z * ${f(K_PRECIP)} * u_show.y);
}

// Cloud extinction at a point. Coverage: a cell with fraction f is cloudy where the shape noise
// exceeds 1 - f, so 50 % cover reads as broken cloud, not haze. Type: overcast cells become
// smooth sheets, partial cover billows into cumulus, high ice stretches into cirrus streaks along
// the upper wind. lod (0-1) fades out octaves too fine to resolve at this distance.
float cloudExtinction(vec3 h, vec3 g, float lod, float lodBase) {
  float cover = clamp(max(h.y, h.x * 3.0), 0.0, 1.0);
  if (cover < 0.01 || u_show.x < 0.5) return 0.0;
  vec3 km = localKm(g);

  float cirrus = smoothstep(6500.0, 8500.0, g.z);
  float sheet = smoothstep(0.75, 0.95, cover) * (1.0 - cirrus);

  float n;
  float s;
  if (u_hasNoise > 0.5) {
    // Cumulus: Perlin-Worley lobes (a 7 km period holds lobes of 1-2 km), squashed a little
    // vertically, then eroded at the edges by finer Worley noise into wisps.
    vec4 b = noise3(km / vec3(7.0, 7.0, 4.5));
    float wf = b.g * 0.625 + b.b * 0.25 + b.a * 0.125;
    float pw = clamp((b.r - 0.45) / 0.38, 0.0, 1.0);
    n = clamp((pw - (wf - 1.0)) / (2.0 - wf), 0.0, 1.0);
    // Far away the lobes are smaller than a march step: fade them to their mean.
    n = mix(0.55, n, lodBase);
    vec4 dn = noise3(km / vec3(1.2, 1.2, 0.9) + 0.37);
    float df = dn.g * 0.625 + dn.b * 0.25 + dn.a * 0.125;
#ifdef FINE_DETAIL
    n -= (1.0 - n) * df * 0.45 * lod;
#else
    n -= (1.0 - n) * df * 0.3 * lod;
#endif
    // Stratus/overcast: the same noise stretched flat, so the sheet has broad undulations and
    // rolls rather than lumps.
    vec4 sb = noise3(km / vec3(16.0, 16.0, 2.0) + 0.61);
    s = 0.4 + 0.45 * clamp((sb.r - 0.45) / 0.38, 0.0, 1.0) + 0.15 * lod * (dn.g - 0.5);
  } else {
    // Until the noise texture is ready: value-noise shapes.
    n = 0.55 * valueNoise(km / vec3(1.6, 1.6, 0.9));
    n += 0.30 * mix(0.5, billow(km / vec3(0.45, 0.45, 0.35) + 3.1), lod);
    n += 0.075;
    s = 0.35 + 0.4 * valueNoise(km / vec3(6.0, 6.0, 0.8) + 11.0);
    s += 0.25 * mix(0.5, billow(km / vec3(1.4, 1.4, 0.35) + 23.0), lod);
  }
  n = mix(n, s, sheet);

  // Cirrus: long streaks along the wind, thin across it.
  vec2 w = u_wind.xy;
  vec2 along = vec2(dot(km.xy, w), dot(km.xy, vec2(-w.y, w.x)));
  float c = valueNoise(vec3(along.x / 9.0, along.y / 0.7, km.z / 0.4)) * 0.7 + 0.3 * mix(0.5, valueNoise(vec3(along.x / 2.0, along.y / 0.2, km.z / 0.2)), lod);
  n = mix(n, c, cirrus);

  float edge = mix(0.22, 0.08, lod); // softer edges far away (anti-aliasing)
  float inCloud = smoothstep(1.0 - cover - edge, 1.0 - cover + edge, n);
  float mean = u_levels.w * (h.x * ${f(K_CLOUD)} + h.y * ${f(K_FRACTION)});
  // Cirrus is thin ice: keep it translucent.
  return mean / max(cover, 0.15) * inCloud * mix(1.0, 0.35, cirrus);
}

// Rain and snow as falling curtains: vertical streaks drifting down over time.
float precipExtinction(vec3 h, vec3 g, float lod) {
  if (u_show.y < 0.01) return 0.0;
  // If the volume has rain, use h.z. If rain is boosted or simulated (> 1.0), inject rain under cloud cover:
  float rainMix = max(h.z, u_show.y > 1.0 ? (u_show.y - 1.0) * 0.8 * smoothstep(0.08, 0.45, max(h.x * 2.5, h.y)) : 0.0);
  if (rainMix < 1e-4) return 0.0;
  vec3 km = localKm(g);
  float fall = u_wind.z * 0.35; // km of streak pattern per second
  float streak = valueNoise(vec3(km.xy / 0.35, km.z / 2.5 + fall));
  float curtain = valueNoise(vec3(km.xy / 2.5, 0.0) + 5.0);
  float shape = mix(0.6, smoothstep(0.25, 0.8, streak * 0.6 + curtain * 0.6), lod);
  return u_levels.w * rainMix * ${f(K_PRECIP)} * shape * 1.8 * min(u_show.y, 2.0);
}

// ---------------------------------------------------------------- atmosphere
//
// A single-scattering atmosphere (Rayleigh + Mie + ozone absorption) over a spherical Earth,
// the same model for the sky, the sunlight that reaches every cloud and fog bank, and the haze
// between the camera and anything it sees. Units: sunlight irradiance = 1; EXPOSURE maps the
// result to the screen.

const vec3 BETA_R = vec3(5.802e-6, 13.558e-6, 33.1e-6);   // Rayleigh scattering at sea level, 1/m
const float BETA_M_S = 3.996e-6;                          // Mie scattering, 1/m
const float BETA_M_E = 4.40e-6;                           // Mie extinction, 1/m
const vec3 BETA_O = vec3(0.650e-6, 1.881e-6, 0.085e-6);   // ozone absorption, 1/m
const float H_R = 8000.0;
const float H_M = 1200.0;
const float ATMO_TOP = 100000.0;
const float MIE_G = 0.8;
const float EXPOSURE = 16.0;
const float SUN_DISC_RADIANCE = 60.0;

// Eyes open up as the light goes: the exposure grows from a sun 5 deg up to 6 deg below the horizon,
// so twilight colours show, and returns to normal by 14 deg below, so that night stays dark.
float twilightGain(float sunUp) {
  float dusk = 1.0 - smoothstep(-0.105, 0.087, sunUp);
  float night = 1.0 - smoothstep(-0.242, -0.122, sunUp);
  return exp2(6.0 * dusk * (1.0 - night));
}
const float SUN_COS_RADIUS = 0.99998930;                  // cos(0.265°)

// u_air: x = haze multiplier for the humid boundary layer, y = radius of the ground under the
// camera (m), used as the sphere the atmosphere sits on.
float mieBoost(float h) {
  return 1.0 + (u_air.x - 1.0) * exp(-max(h, 0.0) / 1500.0);
}

vec3 airExtinction(float h) {
  h = max(h, 0.0);
  float ozone = max(0.0, 1.0 - abs(h - 25000.0) / 15000.0);
  return BETA_R * exp(-h / H_R) + vec3(BETA_M_E * exp(-h / H_M) * mieBoost(h)) + BETA_O * ozone;
}

float rayleighPhase(float c) {
  return 3.0 / (16.0 * PI) * (1.0 + c * c);
}

float miePhase(float c) {
  float g2 = MIE_G * MIE_G;
  return 3.0 / (8.0 * PI) * (1.0 - g2) * (1.0 + c * c) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * MIE_G * c, 1.5));
}

// Sunlight left after the path from a point at height h to the top of the atmosphere, for a sun
// at cosine-of-zenith mu. Zero when the Earth is in the way (after sunset at that height).
vec3 sunTransmittance(float h, float mu) {
  float rg = u_air.y;
  float r = rg + max(h, 0.0);
  if (mu < 0.0 && r * r * (mu * mu - 1.0) + rg * rg > 0.0) return vec3(0.0);
  float rt = rg + ATMO_TOP;
  float d = -r * mu + sqrt(max(r * r * (mu * mu - 1.0) + rt * rt, 0.0));
  float ds = d / 6.0;
  vec3 od = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    float sx = (float(i) + 0.5) * ds;
    od += airExtinction(sqrt(r * r + sx * sx + 2.0 * r * sx * mu) - rg) * ds;
  }
  return exp(-od);
}

// Light the air scatters toward the viewer per metre, at height h, for sunlight sunT arriving.
// A small isotropic term stands in for multiple scattering (keeps the horizon and twilight from
// going too dark).
vec3 airInScatter(float h, float cosT, vec3 sunT) {
  h = max(h, 0.0);
  vec3 r = BETA_R * exp(-h / H_R);
  float m = BETA_M_S * exp(-h / H_M) * mieBoost(h);
  return (r * (rayleighPhase(cosT) + 0.03) + vec3(m * (miePhase(cosT) + 0.03))) * sunT;
}

float heightAt(vec3 p) {
  return length(p) - u_air.y;
}

// Air between ta and tb along the ray, with no cloud: adds in-scattered light to col and
// attenuates Tair. Samples are packed toward ta, where the air is usually densest.
void airSegment(vec3 ro, vec3 rd, vec3 L, float cosT, float ta, float tb, inout vec3 col, inout vec3 Tair) {
  if (tb <= ta) return;
  float span = tb - ta;
  for (int i = 0; i < 12; i++) {
    float x0 = float(i) / 12.0;
    float x1 = float(i + 1) / 12.0;
    float t = ta + span * (0.5 * (x0 * x0 + x1 * x1));
    float ds = span * (x1 * x1 - x0 * x0);
    vec3 p = ro + rd * t;
    float h = heightAt(p);
    vec3 ext = airExtinction(h);
    vec3 S = airInScatter(h, cosT, sunTransmittance(h, dot(normalize(p), L)));
    vec3 tr = exp(-ext * ds);
    col += Tair * S * (1.0 - tr) / max(ext, vec3(1e-12));
    Tair *= tr;
  }
}

// Sky light reaching a point from above, for lighting cloud bases, fog and rain: the
// in-scatter of the column above it, roughly. Computed once per pixel at the camera.
vec3 skyAmbient(vec3 ro, vec3 L) {
  vec3 up = normalize(ro);
  vec3 c = vec3(0.0);
  vec3 T = vec3(1.0);
  airSegment(ro, up, L, dot(up, L), 0.0, ATMO_TOP, c, T);
  // A hemisphere of sky is brighter than the zenith alone.
  return c * 2.2;
}

// ---------------------------------------------------------------- rainbow (optical)

// Colour across the primary bow: t in [0,1] maps violet (inner edge) to red (outer).
vec3 bowSpectrum(float t) {
  float x = clamp(t, 0.0, 1.0) * 7.0;
  if (x < 1.0) return mix(vec3(138.0, 43.0, 226.0), vec3(75.0, 60.0, 230.0), x) / 255.0;
  if (x < 2.0) return mix(vec3(75.0, 60.0, 230.0), vec3(40.0, 120.0, 255.0), x - 1.0) / 255.0;
  if (x < 3.0) return mix(vec3(40.0, 120.0, 255.0), vec3(40.0, 210.0, 210.0), x - 2.0) / 255.0;
  if (x < 4.0) return mix(vec3(40.0, 210.0, 210.0), vec3(70.0, 210.0, 90.0), x - 3.0) / 255.0;
  if (x < 5.0) return mix(vec3(70.0, 210.0, 90.0), vec3(250.0, 230.0, 60.0), x - 4.0) / 255.0;
  if (x < 6.0) return mix(vec3(250.0, 230.0, 60.0), vec3(255.0, 150.0, 40.0), x - 5.0) / 255.0;
  return mix(vec3(255.0, 150.0, 40.0), vec3(255.0, 50.0, 40.0), x - 6.0) / 255.0;
}

// Light a raindrop field sends back toward the viewer at this view angle from the antisolar
// point: the primary bow at 40.6°–42.4°, the fainter reversed secondary at 50°–53°, a brighter
// sky inside the primary and the darker Alexander band between the two. Multiply by the sunlit
// rain the ray passes through. Physical, so it sits where a real one would: low or below the
// horizon when the sun is high.
vec3 rainbowResponse(vec3 rd, vec3 L) {
  float angle = degrees(acos(clamp(dot(rd, -L), -1.0, 1.0)));
  float t1 = (angle - 40.6) / 1.8;
  float primary = smoothstep(-0.15, 0.0, t1) * smoothstep(1.15, 1.0, t1);
  float t2 = (angle - 50.0) / 3.0;
  float secondary = smoothstep(-0.1, 0.0, t2) * smoothstep(1.1, 1.0, t2);
  float inside = smoothstep(30.0, 40.6, angle) * step(angle, 40.6) * 0.12;
  return bowSpectrum(clamp(t1, 0.0, 1.0)) * primary * 1.6 +
         bowSpectrum(1.0 - clamp(t2, 0.0, 1.0)) * secondary * 0.5 + vec3(inside);
}

// ---------------------------------------------------------------- lightning

// A flash lights the cloud around a stroke from inside (inverse-square-ish, short range).
float lightFalloff(vec3 p, vec4 light) {
  if (light.w <= 0.0) return 0.0;
  float d = length(p - light.xyz);
  return light.w * exp(-d / 1400.0) * (700.0 / (d + 200.0));
}

vec3 lightningIllumination(vec3 p) {
  float lum = lightFalloff(p, u_light0) + lightFalloff(p, u_light1);
#if N_LIGHTS > 2
  lum += lightFalloff(p, u_light2) + lightFalloff(p, u_light3);
#endif
  return vec3(0.85, 0.9, 1.0) * lum * 0.6;
}

// Total flash brightness seen from the camera, for lighting up the sky behind the clouds.
float flashGlow() {
  float g = u_light0.w + u_light1.w;
#if N_LIGHTS > 2
  g += u_light2.w + u_light3.w;
#endif
  return g;
}

// ---------------------------------------------------------------- lighting helpers

float hg(float c, float g) {
  float d = 1.0 + g * g - 2.0 * g * c;
  return (1.0 - g * g) / (4.0 * PI * d * sqrt(d));
}

// Cloud optical depth toward the sun, with steps that grow (150 m, 300 m, 600 m ...).
float sunOpticalDepth(vec3 p, vec3 L, vec3 up) {
  float lv = dot(L, up);
  float worldPerM = 1.0 / sqrt(max(1.0 - lv * lv, 0.0) + (lv / u_levels.z) * (lv / u_levels.z));
  float tau = 0.0;
  float t = 0.0;
  float stepLen = 150.0;
  for (int j = 0; j < LIGHT_STEPS; j++) {
    t += stepLen;
    Probe r = probe(p + L * (t - 0.5 * stepLen) * worldPerM);
    tau += meanExtinction(gridFields(r)) * stepLen;
    stepLen *= 2.0;
  }
  return tau;
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 uv = v_textureCoordinates;
  vec2 fc = uv * czm_viewport.zw;
  vec4 q = czm_inverseProjection * vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  vec3 dirEye = normalize(q.xyz / q.w);
  vec3 rd = normalize((czm_inverseView * vec4(dirEye, 0.0)).xyz);
  vec3 ro = czm_inverseView[3].xyz;
  vec3 L = u_sun;
  float cosT = dot(rd, L);

  // Sky or not: the depth texture is exactly 1 where nothing was drawn. For drawn primitives it
  // holds exact log depth; for terrain its distance is unreliable (we use the ground sphere).
  float dRaw = texture(depthTexture, uv).r;
  bool isSky = dRaw >= 1.0;
  float tScene = 1e30;
  if (!isSky && u_logDepth > 0.5) {
    float zView = exp2(dRaw * czm_log2FarDepthFromNearPlusOne) - 1.0 + czm_currentFrustum.x;
    tScene = zView / max(-dirEye.z, 1e-4);
  }
  vec2 tg = raySphere(ro, rd, u_air.y);           // the ground sphere under the camera
  vec2 tTop = raySphere(ro, rd, u_air.y + ATMO_TOP);
  float tGround = tg.x > 0.0 ? tg.x : 1e30;
  // Where the view ray ends: the sky's far edge, a drawn object, or the ground.
  float tEnd = isSky ? max(tTop.y, 0.0) : min(tScene, tGround);

  // Cloud volume bounds.
  vec2 tb = raySphere(ro - u_center, rd, u_radii.x);
  vec2 to = raySphere(ro, rd, u_radii.z);
  float t0 = max(max(tb.x, to.x), 0.0);
  float t1 = min(min(min(tb.y, to.y), ${MAX_DISTANCE_M.toFixed(1)}), tEnd);

  float phase = mix(hg(cosT, 0.7), hg(cosT, -0.25), 0.3);
  float exag = u_levels.z;
  float jitter = fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))));
  vec3 ambient = skyAmbient(ro, L);

  vec3 col = vec3(0.0);     // radiance reaching the camera (linear)
  vec3 Tair = vec3(1.0);    // transmittance of the air so far
  float T = 1.0;            // transmittance of cloud, rain and fog so far
  float groundShadow = 1.0;
  float sunTclear = 1.0;
  bool hitGround = false;
  vec3 rainLight = vec3(0.0);  // sunlit rain along the ray, for the rainbow
  float pixelAngle = 2.0 / (czm_viewport.w * czm_projection[1][1]);

  // Air from the camera to the cloud volume.
  airSegment(ro, rd, L, cosT, 0.0, min(t0, tEnd), col, Tair);

  if (t1 > t0) {
    float span = t1 - t0;
    float tLast = t0;
    for (int i = 0; i < MAX_STEPS; i++) {
      if (T < 0.005) break;
      float x0 = (float(i) + jitter) / float(MAX_STEPS);
      float t = t0 + span * x0 * x0;
      float ds = span * 2.0 * x0 / float(MAX_STEPS) + 1.0;
      tLast = t;
      vec3 p = ro + rd * t;
      vec3 up = normalize(p);
      Probe r = probe(p);
      float ground = r.inside ? terrainOf(r) : -1e9;
      // Where the real ground near the camera is below the model's (a valley it smooths over), the
      // view goes on down to the real one.
      if (r.inside && r.g.z < ground + min(u_groundFix, 0.0) * exp(-t / 20000.0) - 1.0) {
        hitGround = true;
        if (dot(L, up) > 0.0) groundShadow = exp(-sunOpticalDepth(p, L, up));
        break;
      }
      float h = heightAt(p) / exag;
      float mu = dot(L, up);
      vec3 sunAtm = sunTransmittance(h, mu);   // sunlight after the atmosphere above this point
      float dv = dot(rd, up) * ds;
      float dsPhys = sqrt(max(ds * ds - dv * dv, 0.0) + (dv / exag) * (dv / exag));

      // The air itself, lit by the sun where no cloud shades it (shafts under broken cloud).
#ifdef SHAFTS
      if (mod(float(i), 3.0) < 0.5 && r.g.z < 9000.0 && mu > -0.1) sunTclear = exp(-sunOpticalDepth(p, L, up));
#endif
      vec3 airExt = airExtinction(h);
      vec3 airTr = exp(-airExt * dsPhys);
      col += T * Tair * airInScatter(h, cosT, sunAtm * sunTclear) * (1.0 - airTr) / max(airExt, vec3(1e-12));
      Tair *= airTr;

      vec3 hf = gridFields(r);
      float lod = clamp(1.0 - t * pixelAngle / 250.0, 0.0, 1.0) * clamp(1.5 - dsPhys / 600.0, 0.0, 1.0);
      float lodBase = clamp(1.0 - t * pixelAngle / 1500.0, 0.0, 1.0) * clamp(2.0 - dsPhys / 1500.0, 0.0, 1.0);
      float cloud = cloudExtinction(hf, r.g, lod, lodBase);
      float precip = precipExtinction(hf, r.g, lod);
      // Fog sits on the real ground near the camera, on the model ground far away.
      float fogAgl = r.g.z - ground - u_groundFix * exp(-t / 20000.0);
      float fog = r.inside ? fogExtinction(r, fogAgl, localKm(r.g)) : 0.0;
      float sig = cloud + precip + fog;
      if (sig < 1e-7) continue;

      float tauL = mu > -0.1 ? sunOpticalDepth(p, L, up) : 0.0;
      Probe above = probe(p + up * 600.0 * exag);
      float tauUp = meanExtinction(gridFields(above)) * 1200.0;

      // Sunlight: single scattering with the cloud's own shadow (sharp, forward lobe gives
      // silver linings), plus multiple scattering that is shadowed far less. Powder darkens
      // thin edges facing the sun.
      float single = phase * exp(-tauL);
      float multi = 0.06 * exp(-0.15 * tauL);
      float powder = 1.0 - exp(-2.0 * sig * 400.0);
      float sunLight = (single + multi) * mix(1.0, powder, 0.5 * (1.0 - cosT) * 0.5 + 0.25);
      // Sky light: blue under clear sky; under cloud it is scattered grey and dimmer.
      float open = exp(-0.3 * tauUp);
      vec3 skyLight = mix(vec3(dot(ambient, vec3(0.2126, 0.7152, 0.0722))), ambient, open);
      vec3 lum = sunAtm * sunLight + skyLight * mix(0.5, 1.0, open) * 0.6;
      lum += lightningIllumination(p);

      vec3 albedo = (cloud * vec3(1.0) + precip * vec3(0.55, 0.6, 0.68) + fog * vec3(0.95)) / sig;
      float tr = exp(-sig * dsPhys);
      col += T * Tair * albedo * lum * (1.0 - tr);
      if (precip > 0.0 && u_rainbow > 0.5)
        rainLight += T * Tair * sunAtm * exp(-tauL) * precip * dsPhys;
      T *= tr;
    }
    if (!hitGround) {
      // Air beyond the cloud volume up to the end of the view ray.
      airSegment(ro, rd, L, cosT, t1, tEnd, col, Tair);
    }
  } else {
    airSegment(ro, rd, L, cosT, t0, tEnd, col, Tair);
  }

  if (isSky) {
    // The sun's disc, seen through whatever is in front of it.
    float disc = smoothstep(SUN_COS_RADIUS - 0.000004, SUN_COS_RADIUS + 0.000004, cosT);
    col += T * Tair * sunTransmittance(heightAt(ro), dot(normalize(ro), L)) * SUN_DISC_RADIANCE * disc;
    // A lightning flash briefly brightens the sky behind the clouds.
    col += T * vec3(0.6, 0.65, 0.8) * flashGlow() * 0.01;
  }

  // Optical rainbow: only where sunlit rain is in view, and only when the forecast allows one.
  if (u_rainbow > 0.5) {
    float rain = 1.0 - exp(-length(rainLight) * 600.0);
    // Seen from the ground a rainbow is an arch: the ground hides the lower part of the circle.
    // The camera usually flies above the pin, where sunlit rain below the horizon would close
    // the circle (as from an aircraft), so the bow is cut at the horizontal, as a person standing
    // at the pin sees it. With the sun above 42 deg the whole bow is below it: no rainbow.
    float elev = dot(rd, normalize(ro));
    float aboveHorizon = smoothstep(-0.004, 0.012, elev);
    col += rainbowResponse(rd, L) * rain * aboveHorizon * 0.025;
  }

  vec3 ldr = aces(col * EXPOSURE * twilightGain(dot(normalize(ro), L)));
  float a;
  if (isSky) {
    // Our sky replaces Cesium's. At night it fades out so Cesium's stars show through.
    float skyOpacity = clamp(dot(ldr, vec3(0.333)) * 12.0, 0.0, 1.0);
    a = 1.0 - T * (1.0 - skyOpacity);
  } else {
    // Ground: dimmed by the air and cloud in front of it and by cloud shadow, plus in-scatter.
    float airT = dot(Tair, vec3(0.2126, 0.7152, 0.0722));
    a = 1.0 - T * airT * mix(1.0, groundShadow, 0.45);
  }
  out_FragColor = vec4(ldr, clamp(a, 0.0, 1.0));
}
`;
}

const COMPOSITE_SHADER = /* glsl */ `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform sampler2D u_volume;
uniform vec4 u_precipParams; // x: intensity 0-1.5, y: 1 for snow, z: time (s), w: wind (m/s, east)
uniform float u_temperature; // 2 m temperature at the pin (°C)
in vec2 v_textureCoordinates;

// Manual bilinear upsampling: another stage's output is sampled with NEAREST filtering.
vec4 bilinear(sampler2D t, vec2 uv) {
  vec2 size = vec2(textureSize(t, 0));
  vec2 p = uv * size - 0.5;
  vec2 f = fract(p);
  ivec2 i = ivec2(floor(p));
  ivec2 m = ivec2(size) - 1;
  vec4 a = texelFetch(t, clamp(i, ivec2(0), m), 0);
  vec4 b = texelFetch(t, clamp(i + ivec2(1, 0), ivec2(0), m), 0);
  vec4 c = texelFetch(t, clamp(i + ivec2(0, 1), ivec2(0), m), 0);
  vec4 d = texelFetch(t, clamp(i + ivec2(1, 1), ivec2(0), m), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

// Precipitation close to the camera, in 3D. Drops live on vertical cylinders around the camera
// (radius R metres), fixed to the world's east/north/up, so they shift with perspective as the
// view turns and nearer drops look bigger. u, v are metres along and up the cylinder.
float rainDrops(vec2 uv, float R, float t, float seed) {
  vec2 cell = vec2(0.35, 1.6);                 // spacing of drops around and up the cylinder
  vec2 p = uv / cell;
  float col = floor(p.x);
  p.y += t * 9.0 / cell.y + hash21(vec2(col, seed)) * 40.0;   // ~9 m/s fall speed
  vec2 id = floor(p);
  vec2 f = fract(p);
  float h = hash21(id + seed);
  if (h < 0.45) return 0.0;
  float cx = 0.15 + 0.7 * hash21(id + seed + 7.1);
  // Drop width ~1 mm, smeared into a ~0.5 m streak by motion; width in cell units, at least a
  // fraction of a pixel so far drops do not alias.
  float w = max(0.004 / cell.x, R * 0.0015 / cell.x);
  float across = smoothstep(w, 0.0, abs(f.x - cx));
  float y0 = hash21(id + seed + 5.9) * 0.6;
  float along = smoothstep(y0, y0 + 0.05, f.y) * smoothstep(y0 + 0.35, y0 + 0.25, f.y);
  return across * along * (0.4 + 0.6 * h);
}

float snowFlakes(vec2 uv, float R, float t, float seed) {
  vec2 cell = vec2(0.6, 0.6);
  vec2 p = uv / cell;
  p.y += t * 1.1 / cell.y;                     // ~1 m/s
  p.x += sin(t * 0.8 + p.y * 1.3 + seed) * 0.25;
  vec2 id = floor(p);
  vec2 f = fract(p) - 0.5;
  float h = hash21(id + seed);
  if (h < 0.55) return 0.0;
  vec2 c = vec2(hash21(id + seed + 1.3), hash21(id + seed + 4.7)) * 0.6 - 0.3;
  float r = max(0.012 / cell.x, R * 0.002 / cell.x) * (0.6 + 0.8 * hash21(id + seed + 9.1));
  return smoothstep(r, r * 0.3, length(f - c));
}

void main() {
  vec2 uv = v_textureCoordinates;
  float tSec = u_precipParams.z;

  // Hot air over the ground: a faint shimmer low in the view (a real mirage effect).
  float heat = smoothstep(32.0, 42.0, u_temperature);
  vec2 uvScene = uv;
  if (heat > 0.0) {
    float band = smoothstep(0.6, 0.3, uv.y);
    uvScene.x += sin(uv.y * 220.0 + tSec * 7.0) * 0.0007 * heat * band;
  }
  vec4 scene = texture(colorTexture, uvScene);
  // Four bilinear taps half a low-res texel apart: smooths the dithering grain of the march.
  vec2 o = 0.5 / vec2(textureSize(u_volume, 0));
  vec4 v = 0.25 * (bilinear(u_volume, uv + vec2(-o.x, -o.y)) + bilinear(u_volume, uv + vec2(o.x, -o.y)) +
                   bilinear(u_volume, uv + vec2(-o.x, o.y)) + bilinear(u_volume, uv + vec2(o.x, o.y)));
  vec3 col = scene.rgb * (1.0 - v.a) + v.rgb;

  float amount = u_precipParams.x;
  if (amount > 0.01) {
    // View ray in the camera's east/north/up frame.
    vec4 q = czm_inverseProjection * vec4(uv * 2.0 - 1.0, 0.0, 1.0);
    vec3 dirEye = normalize(q.xyz / q.w);
    vec3 rd = normalize((czm_inverseView * vec4(dirEye, 0.0)).xyz);
    vec3 ro = czm_inverseView[3].xyz;
    vec3 up = normalize(ro);
    vec3 east = normalize(cross(vec3(0.0, 0.0, 1.0), up));
    vec3 north = cross(up, east);
    vec3 d = vec3(dot(rd, east), dot(rd, north), dot(rd, up));
    float horiz = max(length(d.xy), 1e-3);
    float theta = atan(d.y, d.x);
    // Distance to whatever the scene drew here, so drops behind it are hidden.
    float dRaw = texture(depthTexture, uv).r;
    float tScene = 1e30;
    if (dRaw < 1.0) {
      float zView = exp2(dRaw * czm_log2FarDepthFromNearPlusOne) - 1.0 + czm_currentFrustum.x;
      tScene = zView / max(-dirEye.z, 1e-4);
    }
    // Drops are lit like the scene around them: bright against a bright sky, dim under storms.
    float light = 0.35 + 0.65 * dot(col, vec3(0.333));
    bool snow = u_precipParams.y > 0.5;
    float windSlant = clamp(u_precipParams.w * (snow ? 0.15 : 0.04), -0.6, 0.6);
    float acc = 0.0;
    for (int k = 0; k < 5; k++) {
      float R = 2.0 * pow(1.85, float(k));      // 2, 3.7, 6.8, 12.5, 23 m
      float tHit = R / horiz;
      if (tHit > tScene) break;
      float vz = tHit * d.z;                     // height of the hit on the cylinder (m)
      vec2 cyl = vec2(theta * R + vz * windSlant, -vz);
      float layer = snow ? snowFlakes(cyl, R, tSec, float(k) * 17.0) : rainDrops(cyl, R, tSec, float(k) * 17.0);
      // Far layers are fainter (they blur into the haze of the shower).
      acc += layer * mix(1.0, 0.35, float(k) / 4.0);
    }
    float density = clamp(amount, 0.0, 1.5);
    vec3 pc = snow ? vec3(1.0) : vec3(0.82, 0.88, 0.96);
    col = mix(col, pc * light * 1.15, clamp(acc * density * (snow ? 0.85 : 0.45), 0.0, 0.9));
    // The shower itself softens the view a little (more for heavy rain and snow).
    col = mix(col, vec3(dot(col, vec3(0.333))) * 1.02, clamp(density * 0.08, 0.0, 0.12));
  }

  out_FragColor = vec4(col, scene.a);
}
`;

/** What the shader needs from a volume, or null when the volume cannot be drawn this way. */
export interface PreparedVolume {
  atlas: VolumeAtlas;
  mapping: GridMapping;
  z0: number;
  dz: number;
  zTop: number;
  bbox: [number, number, number, number];
  /** Unit (east, north) direction of the wind near 9–11 km, for cirrus streaks. */
  upperWind: [number, number];
}

/** Mean wind direction between 9 and 11 km; westerly when the volume has none. */
export function upperWindDirection(v: Volume): [number, number] {
  const u = v.fields["u"];
  const w = v.fields["v"];
  if (!u || !w) return [1, 0];
  let su = 0;
  let sv = 0;
  v.header.levels_m.forEach((z, k) => {
    if (z < 9000 || z > 11000) return;
    for (let y = 0; y < v.ny; y += 2) {
      for (let x = 0; x < v.nx; x += 2) {
        const i = v.index3(k, y, x);
        const a = u.value(i);
        const b = w.value(i);
        if (Number.isFinite(a) && Number.isFinite(b)) {
          su += a;
          sv += b;
        }
      }
    }
  });
  const n = Math.hypot(su, sv);
  return n > 0 ? [su / n, sv / n] : [1, 0];
}

/** A nest drawn inside its parent (a WRF run inside GFS, or a WRF run's ~2 km domain inside its
 *  parent). Each volume has its own projection; they must share the height levels. Returns null,
 *  and the nest is left out, when they do not. */
export function prepareNest(
  nest: Volume,
  parent: PreparedVolume,
  quality: VolumeQuality,
): PreparedVolume | null {
  const p = prepareVolume(nest, quality);
  if (!p) return null;
  return p.z0 === parent.z0 && p.dz === parent.dz && p.atlas.nz === parent.atlas.nz ? p : null;
}

export function prepareVolume(v: Volume, quality: VolumeQuality): PreparedVolume | null {
  const levels = uniformLevels(v.header.levels_m);
  if (!levels) return null;
  const atlas = buildVolumeAtlas(v, quality.maxColumns);
  if (!atlas) return null;
  const mapping = fitGridMapping(v, atlas.stride);
  if (!mapping) return null;
  return {
    atlas,
    mapping,
    ...levels,
    zTop: v.header.levels_m[v.header.levels_m.length - 1]!,
    bbox: v.header.grid.bbox,
    upperWind: upperWindDirection(v),
  };
}

/** Unit vector from the Earth's centre toward the sun at an ISO time, in Earth-fixed
 *  coordinates (the same frame as the shader's world positions). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cesium namespace
export function sunDirection(C: any, isoTime: string) {
  const t = C.JulianDate.fromIso8601(isoTime);
  const inertial = C.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(t);
  const toFixed =
    C.Transforms.computeIcrfToFixedMatrix(t) ?? C.Transforms.computeTemeToPseudoFixedMatrix(t);
  const fixed = C.Matrix3.multiplyByVector(toFixed, inertial, new C.Cartesian3());
  return C.Cartesian3.normalize(fixed, fixed);
}

/** Boundary-layer haze multiplier from 2 m relative humidity: clean air when dry, up to about
 *  three times the Mie haze when the air is near saturation (humid haze, before it becomes fog). */
export function hazeFromHumidity(rh: number): number {
  const x = Math.min(1, Math.max(0, (rh - 40) / 55));
  return 0.8 + 2.2 * x * x;
}

/** Real ground height (Cesium terrain) minus the volume's model terrain under the camera, in
 *  metres; null when either is unknown or the camera is outside the volume. Model terrain is smoothed over a whole grid cell, so near the
 *  camera it can be off by 100 m or more, which matters for a 200 m fog layer. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cesium namespace and viewer
export function groundFix(C: any, viewer: any, v: Volume | null): number | null {
  const carto = viewer.camera.positionCartographic;
  if (!carto || !v) return null;
  const real = groundHeight(viewer.scene.globe, carto);
  if (real === undefined || !Number.isFinite(real)) return null;
  const model = modelGround(v, C.Math.toDegrees(carto.longitude), C.Math.toDegrees(carto.latitude));
  return model === null ? null : real - model;
}

/** The model's ground at a point inside the volume. Asked for every frame, so the last answer is kept. */
const lastGround = new WeakMap<Volume, { key: string; ground: number | null }>();
function modelGround(v: Volume, lon: number, lat: number): number | null {
  const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
  const last = lastGround.get(v);
  if (last?.key === key) return last.ground;
  const [w, s, e, n] = v.header.grid.bbox;
  const inside = lon >= w && lon <= e && lat >= s && lat <= n;
  const ground = inside ? (pinWeather(v, lon, lat)?.terrain ?? null) : null;
  lastGround.set(v, { key, ground });
  return ground;
}

/** Least rain or snow (g/kg) whose falling streaks can be seen. */
const VISIBLE_PRECIP = 0.02;
const rainy = new WeakMap<Volume, boolean>();
export function hasPrecip(v: Volume): boolean {
  let found = rainy.get(v);
  if (found === undefined) {
    found = ["rain", "snow"].some((n) => field3(v, n)?.some((q) => q >= VISIBLE_PRECIP));
    rainy.set(v, found);
  }
  return found;
}

/** Close-up drops fade out as the camera climbs: all within 1.5 km of the ground, none past 2.5. */
export function dropFade(cameraHeightM: number, groundM: number): number {
  return Math.max(0, Math.min(1, (2500 - (cameraHeightM - groundM)) / 1000));
}

/** Depth of the ground fog layer (m): a shallow bank with a soft top, like radiation fog. */
const FOG_DEPTH_M = 200;

/** Forecast values at the grid point nearest the pin (works for lat/lon and WRF grids). */
export function pinWeather(
  v: Volume,
  lon: number,
  lat: number,
): { precipRate: number; t2: number; rh2: number; u10: number; terrain: number } | null {
  const la = v.fields["lat"];
  const lo = v.fields["lon"];
  if (!la || !lo) return null;
  let best = -1;
  let bestD = Infinity;
  const cos = Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i < v.nx * v.ny; i++) {
    const dy = la.value(i) - lat;
    const dx = (lo.value(i) - lon) * cos;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  if (best < 0 || bestD > 1) return null; // the pin is more than ~1 degree outside the grid
  const val = (name: string, fallback: number) => {
    const x = v.fields[name]?.value(best);
    return x !== undefined && Number.isFinite(x) ? x : fallback;
  };
  return {
    precipRate: val("precip_rate", 0),
    t2: val("t2", 20),
    rh2: val("rh2", 50),
    u10: val("u10", 0),
    terrain: val("terrain", 0),
  };
}

/** Screen rain/snow intensity from a precipitation rate (mm/h): none below 0.05 mm/h, a light
 *  drizzle at 0.1, steady rain at 1, heavy at 10 and above. */
export function precipToIntensity(rateMmH: number): number {
  if (!(rateMmH >= 0.05)) return 0;
  return Math.min(1.3, Math.max(0.2, 0.2 + 0.4 * Math.log10(rateMmH / 0.1)));
}

/** The demo page's fog density (Cesium-style: 0.0002 clear, 0.0004 mist, 0.002 dense fog) as a
 *  forced fog amount 0-1. Undefined means no override. */
export function fogAmountFromDensity(density: number | undefined): number {
  if (density === undefined || !Number.isFinite(density)) return 0;
  return Math.min(1, Math.max(0, (density - 0.0002) / 0.0018));
}

/** ?fx=arch draws the S10 arch instead of the optical bow, for comparison. */
function archRequested(): boolean {
  return (
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("fx") === "arch"
  );
}

let stageCounter = 0;

/** A lightning stroke that is currently flashing, with its world-space position and intensity. */
export interface ActiveFlash {
  /** World (ECEF) position of the stroke's midpoint. */
  worldPos: [number, number, number];
  /** Intensity 0–1: how bright the flash is right now. */
  intensity: number;
}

export interface VolumetricLayer extends GlobeLayer {
  /** True while the volume is being drawn by this layer; the stacked fallbacks stay off then. */
  readonly active: boolean;
  /** Set by the storm layer each frame: the strokes that are currently flashing. At most
   *  MAX_LIGHTNING_LIGHTS are used. The volumetric layer reads this in its uniform callbacks. */
  activeFlashes: ActiveFlash[];
  /** Set by the parent: whether the rainbow should be drawn in the volume shader. */
  showRainbow: boolean;
}

/** Compute the midpoint of a stroke in world (ECEF) coordinates.
 *  This is where the lightning point light is placed. */

export function strokeWorldPos(
  C: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  s: Stroke,
  exaggeration: number,
): [number, number, number] {
  const midH = (s.groundM + s.originM) / 2;
  const p = C.Cartesian3.fromDegrees(s.lon, s.lat, midH * exaggeration);
  return [p.x, p.y, p.z];
}

export function createVolumetricLayer(quality: VolumeQuality = detectQuality()): VolumetricLayer {
  let stage: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any -- Cesium object
  let stageVolume: Volume | null = null;
  let stageNests: (Volume | null)[] = [null, null];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cesium Textures
  let nestTextures: any[] = [];
  let atlasTexture: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any -- Cesium Texture
  let noiseTexture: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any -- Cesium Texture
  let active = false;
  const state = {
    exaggeration: 1,
    clouds: 1,
    precip: 1,
    precipIntensity: 0,
    isSnow: false,
    /** Forced fog, 0-1 (demo override). Forecast fog comes from 2 m humidity in the shader. */
    fogAmount: 0,
    /** 2 m temperature at the pin, °C. */
    temperature: 20,
    /** Haze in the lowest ~1.5 km: 1 = clean air, more on humid days (from 2 m humidity). */
    haze: 1,
    /** 10 m eastward wind at the pin (m/s), slants falling rain and snow. */
    windEast: 0,
    /** Ground height at the pin (m), to fade close-up precipitation as the camera climbs. */
    pinGround: 0,
    /** Some volume drawn has rain or snow in it. */
    rainy: false,
  };
  // Cesium's own sky, ground haze and fog, saved while our atmosphere replaces them.
  let savedScene: { sky: boolean; groundAtmosphere: boolean; fogScale: number | undefined } | null =
    null;
  const takeOverScene = (viewer: CesiumViewer) => {
    if (savedScene) return;
    const scene = viewer.scene;
    savedScene = {
      sky: scene.skyAtmosphere?.show ?? true,
      groundAtmosphere: scene.globe?.showGroundAtmosphere ?? true,
      fogScale: scene.fog?.visualDensityScalar,
    };
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = false;
    if (scene.globe) scene.globe.showGroundAtmosphere = false;
    // Keep Cesium's fog for tile culling, but not its look: our air does the haze.
    if (scene.fog && savedScene.fogScale !== undefined) scene.fog.visualDensityScalar = 0.05;
  };
  const restoreScene = (viewer: CesiumViewer) => {
    if (!savedScene) return;
    const scene = viewer.scene;
    try {
      if (scene.skyAtmosphere) scene.skyAtmosphere.show = savedScene.sky;
      if (scene.globe) scene.globe.showGroundAtmosphere = savedScene.groundAtmosphere;
      if (scene.fog && savedScene.fogScale !== undefined)
        scene.fog.visualDensityScalar = savedScene.fogScale;
    } catch {
      /* viewer already torn down */
    }
    savedScene = null;
  };
  const t0 = typeof performance !== "undefined" ? performance.now() : 0;
  const nLights = lightCount(quality);

  // Mutable state written by the storm layer and read by uniform callbacks.
  let _activeFlashes: ActiveFlash[] = [];
  let _showRainbow = false;
  let _sunVector: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cesium namespace
  const updateSun = (C: any, time: Date | undefined, v: Volume) => {
    const iso = time ? time.toISOString() : v.header.valid_time;
    try {
      const s = sunDirection(C, iso);
      if (!_sunVector) {
        _sunVector = s;
      } else {
        _sunVector.x = s.x;
        _sunVector.y = s.y;
        _sunVector.z = s.z;
      }
    } catch {
      if (!_sunVector) _sunVector = new C.Cartesian3(0, 0, 1);
    }
  };

  const remove = (viewer: CesiumViewer) => {
    atlasTexture?.destroy();
    atlasTexture = null;
    for (const t of nestTextures) t?.destroy();
    nestTextures = [];
    noiseTexture?.destroy();
    noiseTexture = null;
    restoreScene(viewer);
    if (stage) {
      try {
        viewer.scene.postProcessStages.remove(stage);
      } catch {
        /* viewer already torn down */
      }
    }
    stage = null;
    stageVolume = null;
    stageNests = [null, null];
    active = false;
  };

  const create = (
    ctx: LayerContext,
    v: Volume,
    prep: PreparedVolume,
    nests: (PreparedVolume | null)[],
  ) => {
    const { C, viewer } = ctx;
    const [w, s, e, n] = prep.bbox;
    const cLon = (w + e) / 2;
    const cLat = (s + n) / 2;
    const rCenter = C.Cartesian3.magnitude(C.Cartesian3.fromDegrees(cLon, cLat, 0));
    const corners = [
      [w, s],
      [w, n],
      [e, s],
      [e, n],
      [cLon, s],
      [cLon, n],
      [w, cLat],
      [e, cLat],
    ];

    // Bounding sphere of the (possibly exaggerated) volume; recomputed when that changes.
    let cachedExag = -1;
    const bound = { center: new C.Cartesian3(), radius: 0 };
    const updateBound = () => {
      if (cachedExag === state.exaggeration) return;
      cachedExag = state.exaggeration;
      const top = prep.zTop * state.exaggeration;
      C.Cartesian3.fromDegrees(cLon, cLat, top / 2, undefined, bound.center);
      let r = 0;
      for (const [lon, lat] of corners) {
        for (const hgt of [0, top]) {
          const p = C.Cartesian3.fromDegrees(lon, lat, hgt);
          r = Math.max(r, C.Cartesian3.distance(p, bound.center));
        }
      }
      bound.radius = r + 20000;
    };

    const { atlas, mapping } = prep;
    updateSun(C, ctx.time, v);
    // Our own textures from raw bytes (row 0 = v 0), linear filtering, clamped at the edges.
    const makeTexture = (a: VolumeAtlas) =>
      new C.Texture({
        context: viewer.scene.context,
        width: a.width,
        height: a.height,
        pixelFormat: C.PixelFormat.RGBA,
        pixelDatatype: C.PixelDatatype.UNSIGNED_BYTE,
        flipY: false,
        source: { width: a.width, height: a.height, arrayBufferView: a.pixels },
        sampler: new C.Sampler({
          wrapS: C.TextureWrap.CLAMP_TO_EDGE,
          wrapT: C.TextureWrap.CLAMP_TO_EDGE,
          minificationFilter: C.TextureMinificationFilter.LINEAR,
          magnificationFilter: C.TextureMagnificationFilter.LINEAR,
        }),
      });
    atlasTexture?.destroy();
    atlasTexture = makeTexture(atlas);
    const texture = atlasTexture;
    for (const t of nestTextures) t?.destroy();
    nestTextures = nests.map((n) => (n ? makeTexture(n.atlas) : null));
    // Cloud noise: generated once in the background; clouds use value noise until it is ready.
    void cloudNoiseAtlasAsync().then((bytes) => {
      if (noiseTexture || viewer.isDestroyed?.()) return;
      viewer.scene.requestRender(); // draw the clouds again, with their shapes
      noiseTexture = new C.Texture({
        context: viewer.scene.context,
        width: NOISE_ATLAS,
        height: NOISE_ATLAS,
        pixelFormat: C.PixelFormat.RGBA,
        pixelDatatype: C.PixelDatatype.UNSIGNED_BYTE,
        flipY: false,
        source: { width: NOISE_ATLAS, height: NOISE_ATLAS, arrayBufferView: bytes },
        sampler: new C.Sampler({
          wrapS: C.TextureWrap.CLAMP_TO_EDGE,
          wrapT: C.TextureWrap.CLAMP_TO_EDGE,
          minificationFilter: C.TextureMinificationFilter.LINEAR,
          magnificationFilter: C.TextureMagnificationFilter.LINEAR,
        }),
      });
    });

    const off4 = new C.Cartesian4(0, 0, 0, 0);
    const scratchLights = [
      new C.Cartesian4(),
      new C.Cartesian4(),
      new C.Cartesian4(),
      new C.Cartesian4(),
    ];
    const lightUniform = (index: number) => () => {
      const fl = _activeFlashes[index];
      if (!fl || fl.intensity <= 0) return off4;
      const s = scratchLights[index]!;
      s.x = fl.worldPos[0];
      s.y = fl.worldPos[1];
      s.z = fl.worldPos[2];
      s.w = fl.intensity;
      return s;
    };

    // The uniform is asked for every frame; the terrain lookups behind it only when the camera has
    // moved, or now and then for tiles that have arrived since.
    const fix = { x: NaN, y: 0, z: 0, at: 0, value: 0 };
    const cachedGroundFix = () => {
      const p = viewer.camera.positionWC;
      const now = performance.now();
      if (p.x !== fix.x || p.y !== fix.y || p.z !== fix.z || now - fix.at > 300) {
        fix.x = p.x;
        fix.y = p.y;
        fix.z = p.z;
        fix.at = now;
        // Against the finest volume there: the march uses that one's ground.
        fix.value =
          groundFix(C, viewer, ctx.data.volumeNest2 ?? null) ??
          groundFix(C, viewer, ctx.data.volumeNest ?? null) ??
          groundFix(C, viewer, v) ??
          0;
      }
      return fix.value;
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cesium Texture
    const nestUniforms = (i: number, n: PreparedVolume | null, tex: any) => ({
      [`u_atlasN${i}`]: () => tex ?? texture,
      [`u_atlasInfoN${i}`]: n
        ? new C.Cartesian4(n.atlas.width, n.atlas.height, n.atlas.tileW, n.atlas.tileH)
        : new C.Cartesian4(1, 1, 1, 1),
      [`u_gridN${i}`]: n
        ? new C.Cartesian4(n.atlas.nx, n.atlas.ny, n.atlas.nz, n.atlas.cols)
        : new C.Cartesian4(2, 2, 1, 1),
      [`u_affIN${i}`]: n ? new C.Cartesian3(...n.mapping.affI) : new C.Cartesian3(),
      [`u_affJN${i}`]: n ? new C.Cartesian3(...n.mapping.affJ) : new C.Cartesian3(),
      [`u_projN${i}`]: n
        ? new C.Cartesian4(n.mapping.mode, n.mapping.n, n.mapping.lon0, n.mapping.F)
        : new C.Cartesian4(),
      [`u_hasNest${i}`]: n ? 1 : 0,
    });
    const uniforms: Record<string, unknown> = {
      u_atlas: () => texture,
      ...nestUniforms(1, nests[0] ?? null, nestTextures[0]),
      ...nestUniforms(2, nests[1] ?? null, nestTextures[1]),
      u_noise: () => noiseTexture ?? texture,
      u_hasNoise: () => (noiseTexture ? 1 : 0),
      u_atlasInfo: new C.Cartesian4(atlas.width, atlas.height, atlas.tileW, atlas.tileH),
      u_grid: new C.Cartesian4(atlas.nx, atlas.ny, atlas.nz, atlas.cols),
      u_levels: () => new C.Cartesian4(prep.z0, prep.dz, state.exaggeration, 1.0),
      u_proj: new C.Cartesian4(mapping.mode, mapping.n, mapping.lon0, mapping.F),
      u_affI: new C.Cartesian3(...mapping.affI),
      u_affJ: new C.Cartesian3(...mapping.affJ),
      u_center: () => {
        updateBound();
        return bound.center;
      },
      u_radii: () => {
        updateBound();
        return new C.Cartesian4(
          bound.radius,
          rCenter - 20000,
          rCenter + prep.zTop * state.exaggeration + 20000,
          0,
        );
      },
      u_show: () => new C.Cartesian2(state.clouds, state.precip),
      u_sun: () => _sunVector,
      u_logDepth: () => (viewer.scene.logarithmicDepthBuffer ? 1 : 0),
      u_wind: () =>
        new C.Cartesian3(
          prep.upperWind[0],
          prep.upperWind[1],
          ((typeof performance !== "undefined" ? performance.now() : 0) - t0) / 1000,
        ),
      u_rainbow: () => (_showRainbow ? 1 : 0),
      u_fog: () => new C.Cartesian2(state.fogAmount, FOG_DEPTH_M),
      u_groundFix: cachedGroundFix,
      u_air: () => {
        const cam = viewer.camera;
        const ground =
          C.Cartesian3.magnitude(cam.positionWC) - (cam.positionCartographic?.height ?? 0);
        return new C.Cartesian2(state.haze, ground);
      },
      u_light0: lightUniform(0),
      u_light1: lightUniform(1),
    };
    if (nLights > 2) {
      uniforms["u_light2"] = lightUniform(2);
      uniforms["u_light3"] = lightUniform(3);
    }

    // Unique even across module copies (hot reload), which Cesium requires of stage names.
    const stageId = `${++stageCounter}_${Math.random().toString(36).slice(2, 8)}`;
    const march = new C.PostProcessStage({
      name: `nimbus_volume_march_${stageId}`,
      fragmentShader: marchShader(quality),
      textureScale: quality.textureScale,
      uniforms,
    });
    const composite = new C.PostProcessStage({
      name: `nimbus_volume_composite_${stageId}`,
      fragmentShader: COMPOSITE_SHADER,
      uniforms: {
        u_volume: march.name,
        u_precipParams: () =>
          new C.Cartesian4(
            // Close-up drops only while the camera is within ~1.5 km of the ground.
            state.precipIntensity *
              dropFade(viewer.camera.positionCartographic?.height ?? 0, state.pinGround),
            state.isSnow ? 1 : 0,
            ((typeof performance !== "undefined" ? performance.now() : 0) - t0) / 1000,
            state.windEast,
          ),
        u_temperature: () => state.temperature,
      },
    });
    stage = new C.PostProcessStageComposite({
      name: `nimbus_volume_${stageId}`,
      stages: [march, composite],
      inputPreviousStageTexture: false,
    });
    viewer.scene.postProcessStages.add(stage);
    stageVolume = v;
    stageNests = [ctx.data.volumeNest ?? null, ctx.data.volumeNest2 ?? null];
    takeOverScene(viewer);
  };

  const build = (ctx: LayerContext) => {
    const { viewer, data, toggles } = ctx;
    state.exaggeration = ctx.exaggeration;
    state.clouds = toggles.clouds ? 1 : 0;
    const v = data.volume;
    // The forecast at the pin drives the close-up effects; the demo page can override each one.
    const pin = v ? pinWeather(v, ctx.center.lon, ctx.center.lat) : null;
    const pInt = ctx.precipIntensity ?? 1.0;
    state.precip = toggles.rain ? pInt : 0;
    state.precipIntensity = toggles.rain
      ? Math.min(1.5, ctx.precipIntensity ?? precipToIntensity(pin?.precipRate ?? 0))
      : 0;
    state.isSnow = ctx.isSnow ?? (pin ? pin.t2 < 1 : false);
    state.temperature = pin?.t2 ?? 20;
    state.haze = hazeFromHumidity(pin?.rh2 ?? 50);
    state.windEast = pin?.u10 ?? 0;
    state.pinGround = pin?.terrain ?? 0;
    state.rainy = [v, data.volumeNest, data.volumeNest2].some((x) => x && hasPrecip(x));
    state.fogAmount = fogAmountFromDensity(ctx.fogDensity);
    // The optical bow is the rainbow; ?fx=arch swaps in the S10 arch for comparison.
    _showRainbow = Boolean(ctx.rainbow) && !archRequested();
    const webgl2 = viewer.scene.context?.webgl2 ?? true;
    if (!v || !webgl2 || (!toggles.clouds && !toggles.rain)) {
      // Keep `active` when only the toggles are off, so the stacked fallbacks stay hidden too.
      if (!v || !webgl2) remove(viewer);
      else if (stage) stage.enabled = false;
      return;
    }
    updateSun(ctx.C, ctx.time, v);
    if (
      stage &&
      stageVolume === v &&
      stageNests[0] === (data.volumeNest ?? null) &&
      stageNests[1] === (data.volumeNest2 ?? null)
    ) {
      stage.enabled = true;
      return;
    }
    remove(viewer);
    const prep = prepareVolume(v, quality);
    if (!prep) return; // unsupported grid: the stacked layers draw it instead
    const n1 = data.volumeNest ? prepareNest(data.volumeNest, prep, quality) : null;
    const n2 = n1 && data.volumeNest2 ? prepareNest(data.volumeNest2, prep, quality) : null;
    create(ctx, v, prep, [n1, n2]);
    active = true;
  };

  let camera: CesiumViewer = null;
  return {
    build(ctx) {
      camera = ctx.viewer.camera;
      build(ctx);
    },
    update(ctx) {
      camera = ctx.viewer.camera;
      build(ctx);
    },
    dispose: remove,
    // What moves in the march and the composite: falling rain and snow, and heat shimmer. Clouds,
    // fog and the rainbow stand still.
    animates: () =>
      Boolean(stage?.enabled) &&
      ((state.precip > 0 && (state.rainy || state.precip > 1)) ||
        (state.precipIntensity > 0.01 &&
          dropFade(camera?.positionCartographic?.height ?? 0, state.pinGround) > 0) ||
        state.temperature > 34),
    get active() {
      return active;
    },
    get activeFlashes() {
      return _activeFlashes;
    },
    set activeFlashes(flashes: ActiveFlash[]) {
      _activeFlashes = flashes.slice(0, nLights);
    },
    get showRainbow() {
      return _showRainbow;
    },
    set showRainbow(v: boolean) {
      _showRainbow = v;
    },
  };
}
