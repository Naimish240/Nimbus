import { describe, expect, it } from "vitest";
import type { GridResponse } from "@/lib/api-types";
import { boxAround, surfaceFromGrid, surfaceFromVolume } from "@/lib/fields";
import { gfsVolume } from "@/test-fixtures/volumes";

describe("boxAround", () => {
  it("is 8 degrees wide, aligned to 2 degrees, and holds the point", () => {
    for (const [lat, lon] of [
      [28.6, 77.2],
      [-5.1, -3.9],
      [0, 0],
      [60.9, 179.9],
    ] as const) {
      const [w, s, e, n] = boxAround(lat, lon);
      expect(e - w).toBe(8);
      expect(n - s).toBe(8);
      expect(Math.abs(w % 2)).toBe(0);
      expect(Math.abs(s % 2)).toBe(0);
      expect(w).toBeLessThanOrEqual(lon - 4);
      expect(lon + 0).toBeLessThan(e);
      expect(lat).toBeGreaterThan(s);
      expect(lat).toBeLessThan(n);
    }
  });

  it("gives neighbouring pins the same box, so they share a cache entry", () => {
    expect(boxAround(28.6, 77.2)).toEqual(boxAround(28.9, 77.6));
  });
});

describe("surfaceFromVolume", () => {
  it("reads t2, rh2 and precip_rate from a real GFS volume", () => {
    const v = gfsVolume();
    const s = surfaceFromVolume(v);
    expect(s.temp.nx).toBe(28);
    expect(s.temp.ny).toBe(33);
    expect(s.temp.bbox).toEqual(v.header.grid.bbox);
    const range = (a: Float32Array) => [Math.min(...a), Math.max(...a)];
    const [tLo, tHi] = range(s.temp.values);
    expect(tLo).toBeGreaterThan(-20);
    expect(tHi).toBeLessThan(40);
    expect(Math.max(...s.humidity.values)).toBeLessThanOrEqual(100);
    expect(Math.min(...s.rain.values)).toBeGreaterThanOrEqual(0);
  });
});

describe("surfaceFromGrid", () => {
  const point = (lat: number, lon: number, t2m: number) => ({
    lat,
    lon,
    t2m,
    rh: 50,
    precip: 1,
    u10: 0,
    v10: 0,
    clouds: 0,
    t_atm: null,
    t_soil: null,
    is_ocean: false,
    sst: null,
    cape: 0,
    visibility_km: 10,
    thunder: false,
    pod_lightning: 0,
    pod_rainbow: 0,
    antisolar_azimuth: 0,
    sun_elevation: 0,
  });

  it("places points by lat/lon and leaves missing cells NaN", () => {
    const grid = {
      lats: [11, 10.5, 10], // north to south, as the API sends them
      lons: [20, 20.5],
      data: [point(10, 20, 1), point(11, 20.5, 6)],
    } as unknown as GridResponse;
    const f = surfaceFromGrid(grid)!;
    expect([f.temp.nx, f.temp.ny]).toEqual([2, 3]);
    expect(f.temp.bbox).toEqual([20, 10, 20.5, 11]);
    expect(f.temp.values[0]).toBe(1); // row 0 = south, x 0 = west
    expect(f.temp.values[2 * 2 + 1]).toBe(6); // north row, east column
    expect(Number.isNaN(f.temp.values[1])).toBe(true);
  });

  it("returns null when there is nothing to draw", () => {
    expect(
      surfaceFromGrid({ lats: [1], lons: [1], data: [] } as unknown as GridResponse),
    ).toBeNull();
  });
});
