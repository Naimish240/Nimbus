import { describe, expect, it } from "vitest";
import { fitGridMapping, project } from "@/components/globe/volume-texture";
import { syntheticVolume } from "@/test-fixtures/volumes";

/** A WRF polar stereographic grid (sphere R = 6370 km, true latitude t1, stand_lon s0), from
 *  WRF's own formulas: rho = R (1 + sin|t1|) tan(pi/4 - h lat / 2). */
function polarGrid(refLat: number, refLon: number, t1: number, s0: number, n: number, dx: number) {
  const R = 6370e3;
  const D = Math.PI / 180;
  const h = t1 < 0 ? -1 : 1;
  const scale = R * (1 + Math.sin(Math.abs(t1) * D));
  const rho0 = scale * Math.tan(Math.PI / 4 - (h * refLat * D) / 2);
  const x0 = rho0 * Math.sin((refLon - s0) * D);
  const y0 = -h * rho0 * Math.cos((refLon - s0) * D);
  const lat = new Float32Array(n * n);
  const lon = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = x0 + (i - (n - 1) / 2) * dx;
      const y = y0 + (j - (n - 1) / 2) * dx;
      const rho = Math.hypot(x, y);
      lat[j * n + i] = h * (90 - (2 * Math.atan(rho / scale)) / D);
      lon[j * n + i] = s0 + Math.atan2(x, -h * y) / D;
    }
  const v = syntheticVolume(n, n, [0, 500], { lat, lon });
  v.header.grid.projection = { type: "polar", truelat1: t1, truelat2: 0, stand_lon: s0 };
  return v;
}

describe("polar stereographic mapping", () => {
  it.each([
    ["north", 72, -40, 72, -40],
    ["south", -75, 165, -75, 165],
  ])("fits a WRF %s polar grid to a fraction of a cell", (_n, refLat, refLon, t1, s0) => {
    const v = polarGrid(refLat, refLon, t1, s0, 60, 6000);
    const m = fitGridMapping(v);
    expect(m).not.toBeNull();
    expect(m!.mode).toBe(3);
    expect(m!.maxError).toBeLessThan(0.05);
    // A point in the middle maps to the middle cell.
    const lat = v.fields["lat"]!.value(v.index2(30, 30));
    const lon = v.fields["lon"]!.value(v.index2(30, 30));
    const [x, y] = project(m!, lon, lat);
    expect(m!.affI[0] + m!.affI[1] * x + m!.affI[2] * y).toBeCloseTo(30, 1);
    expect(m!.affJ[0] + m!.affJ[1] * x + m!.affJ[2] * y).toBeCloseTo(30, 1);
  });
});
