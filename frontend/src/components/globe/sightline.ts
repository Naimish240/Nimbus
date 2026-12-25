import { fitGridMapping, project } from "@/components/globe/volume-texture";
import type { Vec3 } from "@/lib/look";
import type { Volume } from "@/lib/volume";

// How much light from the sky reaches someone on the ground, through the forecast's cloud, rain and
// fog. The same cloud model as the 3D view (layers/volumetric.ts), without its noise: where cover is
// broken the answer is the average over gaps and cloud.

/** Extinction per metre per g/kg of condensate (grid mean). */
export const K_CLOUD = 0.004;
/** Extinction per metre at cloud fraction 1 (grid mean): an overcast 500 m layer has τ ≈ 1.5. */
export const K_FRACTION = 0.003;
/** Extinction per metre per g/kg of rain + snow: curtains you can see through at a distance. */
export const K_PRECIP = 0.002;
/** Optical depth straight up through full ground fog. */
const FOG_TAU = 1.2;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Share of light, 0-1, that gets through along a direction from a place; null when the volume does
 *  not cover the place. */
export function sightlines(v: Volume, lat: number, lon: number): ((dir: Vec3) => number) | null {
  const m = fitGridMapping(v);
  const { cloud_water: water, cloud_ice: ice, cloud_fraction: fraction } = v.fields;
  const { rain, snow, rh2, terrain } = v.fields;
  if (!m || !water || !ice) return null;
  const cell = (la: number, lo: number): [number, number] => {
    const [x, y] = project(m, lo, la);
    return [
      Math.round(m.affI[0] + m.affI[1] * x + m.affI[2] * y),
      Math.round(m.affJ[0] + m.affJ[1] * x + m.affJ[2] * y),
    ];
  };
  const [i0, j0] = cell(lat, lon);
  if (i0 < 0 || j0 < 0 || i0 >= v.nx || j0 >= v.ny) return null;
  const at2 = v.index2(j0, i0);
  const ground = terrain?.value(at2) || 0;
  const fog = smooth(96, 100, rh2?.value(at2) || 0) * FOG_TAU;
  const z = v.header.levels_m;
  const cos = Math.cos((lat * Math.PI) / 180);

  return ([e, n, u]) => {
    if (u <= 0.01) return 0;
    let cover = 0;
    let tau = 0;
    let wet = 0;
    for (let k = 0; k < v.nz; k++) {
      const up = z[k]! - ground;
      if (up < 0) continue;
      const run = up / u; // metres along the sight line
      const [i, j] = cell(lat + (run * n) / 111_200, lon + (run * e) / (111_200 * cos));
      if (i < 0 || j < 0 || i >= v.nx || j >= v.ny) break; // beyond the forecast: taken as clear
      const at = v.index3(k, j, i);
      const mass = (water.value(at) || 0) + (ice.value(at) || 0);
      const share = fraction?.value(at) || 0;
      const below = k > 0 ? Math.max(z[k - 1]!, ground) : ground;
      const above = k + 1 < v.nz ? z[k + 1]! : z[k]!;
      const path = (above - below) / 2 / u;
      const thin = 1 - 0.65 * smooth(6500, 8500, z[k]!); // high ice cloud stays translucent
      cover = Math.max(cover, Math.min(1, Math.max(share, mass * 3)));
      tau += (mass * K_CLOUD + share * K_FRACTION) * thin * path;
      wet += ((rain?.value(at) || 0) + (snow?.value(at) || 0)) * K_PRECIP * path;
    }
    const cloud = cover > 0.01 ? 1 - cover + cover * Math.exp(-tau / cover) : 1;
    return cloud * Math.exp(-wet - fog / u);
  };
}
