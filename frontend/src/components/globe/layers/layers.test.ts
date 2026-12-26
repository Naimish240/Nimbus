import { describe, expect, it } from "vitest";
import { cloudAlpha, cloudLevelCells } from "@/components/globe/layers/clouds";
import { domainBox } from "@/components/globe/layers/domain";
import { rainColumns } from "@/components/globe/layers/rain";
import { nearestIndex, sliceCells } from "@/components/globe/layers/slice";
import {
  ARROW_AGL_M,
  arrowAt,
  arrowDrift,
  GRID,
  windAt,
  windColor,
  windField,
} from "@/components/globe/layers/wind";
import { columnLonLat, gridOutline, nearestLevel } from "@/components/globe/volume-math";
import { gfsVolume, syntheticVolume, wrfVolume, zeros3 } from "@/test-fixtures/volumes";

const LEVELS = [0, 500, 1000, 1500, 2000];

describe("cloudAlpha", () => {
  it("is clear without condensate and saturates below 0.9", () => {
    expect(cloudAlpha(0, 0)).toBe(0);
    expect(cloudAlpha(10, 1)).toBeLessThanOrEqual(0.88);
    expect(cloudAlpha(0.2, 0)).toBeGreaterThan(cloudAlpha(0.1, 0));
  });
  it("lets cloud fraction show where there is no condensate", () => {
    expect(cloudAlpha(0, 1)).toBe(0.5);
  });
});

describe("cloudLevelCells", () => {
  it("puts opacity at the level and column that has cloud water, and nowhere else", () => {
    const nx = 3,
      ny = 2;
    const water = zeros3(nx, ny, LEVELS.length);
    water[(2 * ny + 1) * nx + 2] = 0.5; // level 2, row 1, column 2
    const v = syntheticVolume(nx, ny, LEVELS, { cloud_water: water, cloud_ice: zeros3(nx, ny, 5) });
    const cells = cloudLevelCells(v);
    expect(cells.map((c) => c !== null)).toEqual([false, false, true, false, false]);
    const a = (i: number) => cells[2]![i * 4 + 3]!;
    expect(a(1 * nx + 2)).toBeGreaterThan(100);
    expect(a(0)).toBe(0);
  });

  it("finds cloud in a real GFS volume", () => {
    const cells = cloudLevelCells(gfsVolume());
    expect(cells).toHaveLength(31);
    expect(cells.filter(Boolean).length).toBeGreaterThan(3);
  });
});

describe("rainColumns", () => {
  it("draws one column from the highest rainy level down to the ground", () => {
    const nx = 2,
      ny = 2;
    const rain = zeros3(nx, ny, 5);
    rain[(1 * ny + 0) * nx + 1] = 0.3;
    rain[(3 * ny + 0) * nx + 1] = 0.5; // highest rainy level: 1500 m
    const terrain = new Float32Array([0, 200, 0, 0]);
    const v = syntheticVolume(nx, ny, LEVELS, { rain, terrain });
    const cols = rainColumns(v, 10);
    expect(cols).toHaveLength(1);
    const [lon, lat, bottom, , , top] = cols[0]!.positions;
    expect([lon, lat]).toEqual(columnLonLat(v, 1, 0));
    expect(bottom).toBe(200 * 10); // model terrain, exaggerated
    expect(top).toBe(1500 * 10);
    expect(cols[0]!.color[3]).toBeGreaterThan(0.2);
  });

  it("draws nothing for a dry volume", () => {
    expect(rainColumns(gfsVolume(), 8)).toEqual([]);
  });
});

describe("wind arrows", () => {
  const center = { lon: 0, lat: 0 };
  const flat = (nx: number, ny: number, u: number, v: number) =>
    syntheticVolume(nx, ny, LEVELS, {
      u: new Float32Array(nx * ny * LEVELS.length).fill(u),
      v: new Float32Array(nx * ny * LEVELS.length).fill(v),
    });

  it("draws the old 16 x 16 field around the pin, coloured by speed", () => {
    const vol = gfsVolume();
    const [w, s, e, n] = vol.header.grid.bbox;
    const arrows = windField(
      { volume: vol, surface: null },
      { lon: (w + e) / 2, lat: (s + n) / 2 },
    );
    expect(arrows.length).toBeGreaterThan(0);
    expect(arrows.length).toBeLessThanOrEqual(GRID * GRID);
    expect(windColor(3)).toBe("#34d399");
    expect(windColor(20)).toBe("#f43f5e");
  });

  it("samples the wind just above the model ground, between levels", () => {
    const vol = flat(2, 2, 10, 0);
    const uv = windAt(vol, { x: 0, y: 0 }, ARROW_AGL_M);
    expect(uv?.[0]).toBeCloseTo(10, 3);
    expect(uv?.[1]).toBeCloseTo(0, 3);
  });

  it("drifts each arrow one length downwind through its place, and starts again", () => {
    const a = { lon: 10, lat: 0, u: 8, v: 0, speed: 8, ground: 0, seed: 0 };
    const drift = arrowDrift(a);
    expect(drift.dLon).toBeCloseTo(0.032, 6);
    expect(drift.dLat).toBeCloseTo(0, 6);
    const [tail, , head, lat] = arrowAt(a, drift, 0);
    expect(head).toBeCloseTo(10 - drift.dLon / 2, 6);
    expect(head - tail).toBeCloseTo(drift.dLon * 0.6, 6);
    expect(lat).toBeCloseTo(0, 6);
    const period = 1 / drift.rate;
    expect(arrowAt(a, drift, period / 2)[2]).toBeCloseTo(10, 6);
    expect(arrowAt(a, drift, period * 1.5)[2]).toBeCloseTo(10, 6);
  });

  it("does not draw calm air", () => {
    expect(windField({ volume: flat(2, 2, 0, 0), surface: null }, center)).toEqual([]);
  });
});

describe("sliceCells", () => {
  it("shows cloud, rain and humid air along the line through the point, and leaves ground clear", () => {
    const nx = 4,
      ny = 3;
    const nz = LEVELS.length;
    const water = zeros3(nx, ny, nz);
    const rain = zeros3(nx, ny, nz);
    const rh = new Float32Array(nx * ny * nz).fill(40);
    rh[0] = NaN; // below ground: level 0, row 0, column 0
    water[(2 * ny + 1) * nx + 2] = 0.6;
    rain[(1 * ny + 1) * nx + 3] = 0.5;
    const v = syntheticVolume(nx, ny, LEVELS, {
      cloud_water: water,
      cloud_ice: zeros3(nx, ny, nz),
      rain,
      rh,
    });
    // row 1 is lat 20.25; a point there picks that row for a west-east slice
    const { along, cells } = sliceCells(v, "we", { lon: 10.4, lat: 20.25 });
    expect(along).toBe(nx);
    const px = (k: number, a: number) =>
      Array.from(cells.slice((k * along + a) * 4, (k * along + a) * 4 + 4));
    expect(px(2, 2)[3]).toBeGreaterThan(100); // cloud
    expect(px(2, 2).slice(0, 3)).toEqual([255, 255, 255]);
    expect(px(1, 3)[2]).toBe(255); // rain is blue
    expect(px(1, 3)[3]).toBeGreaterThan(100);
    expect(px(0, 0)[3]).toBe(0); // under ground
    expect(px(4, 1)[3]).toBe(0); // clear dry air
  });

  it("slices south-north along the other axis", () => {
    const nx = 4,
      ny = 3,
      nz = LEVELS.length;
    const water = zeros3(nx, ny, nz);
    water[(1 * ny + 2) * nx + 1] = 0.6; // level 1, row 2, column 1
    const v = syntheticVolume(nx, ny, LEVELS, {
      cloud_water: water,
      cloud_ice: zeros3(nx, ny, nz),
      rain: zeros3(nx, ny, nz),
      rh: new Float32Array(nx * ny * nz).fill(40),
    });
    const { along, cells } = sliceCells(v, "sn", { lon: 10.25, lat: 20 });
    expect(along).toBe(ny);
    expect(cells[(1 * along + 2) * 4 + 3]).toBeGreaterThan(100);
  });

  it("nearestIndex clamps to the grid", () => {
    expect(nearestIndex(0, 10, 11, 4.4)).toBe(4);
    expect(nearestIndex(0, 10, 11, -5)).toBe(0);
    expect(nearestIndex(0, 10, 11, 99)).toBe(10);
    expect(nearestIndex(5, 5, 1, 5)).toBe(0);
  });
});

describe("volume-math", () => {
  it("places GFS columns linearly in the bounding box", () => {
    const v = gfsVolume();
    const [w, s, e, n] = v.header.grid.bbox;
    expect(columnLonLat(v, 0, 0)).toEqual([w, s]);
    const [lon, lat] = columnLonLat(v, v.nx - 1, v.ny - 1);
    expect(lon).toBeCloseTo(e, 6);
    expect(lat).toBeCloseTo(n, 6);
  });

  it("places WRF columns by their own lat/lon, not by the bounding box", () => {
    const v = wrfVolume();
    const lat = v.fields["lat"]!.toFloat32();
    const lon = v.fields["lon"]!.toFloat32();
    const [x, y] = [7, 11];
    expect(columnLonLat(v, x, y)).toEqual([lon[y * v.nx + x], lat[y * v.nx + x]]);
    // Lambert rows are not parallels: the west column drifts in longitude with latitude
    expect(lon[0]).not.toBeCloseTo(lon[(v.ny - 1) * v.nx]!, 3);
  });

  it("outlines the grid edge as a closed ring of the right length", () => {
    const v = gfsVolume();
    expect(gridOutline(v)).toHaveLength(2 * (v.nx + v.ny) - 4);
  });

  it("builds a domain box with two rings and four verticals", () => {
    const segs = domainBox(wrfVolume(), 8);
    expect(segs).toHaveLength(6);
    const top = wrfVolume().header.levels_m.at(-1)! * 8;
    expect(segs[1]!.positions[2]).toBe(top);
    expect(segs.slice(2).every((s) => s.positions[2] === 0 && s.positions[5] === top)).toBe(true);
  });

  it("finds the nearest level", () => {
    expect(nearestLevel(LEVELS, 1100)).toBe(2);
    expect(nearestLevel(LEVELS, 99999)).toBe(4);
  });
});
