import { describe, expect, it } from "vitest";
import { sightlines } from "@/components/globe/sightline";
import { syntheticVolume } from "@/test-fixtures/volumes";
import { angles, direction } from "./look";
import { faintestMagnitude, nightSky, starDirections } from "./night-sky";
import { aboveHills, HORIZON_STEPS } from "./sky-drawing";
import { solarPosition } from "./sun";

const NIGHT = new Date("2026-12-25T18:30:00Z"); // midnight in Delhi
const clear = () => 1;

describe("star chart", () => {
  it("puts Polaris in the north at the height of the latitude", () => {
    const p = angles(starDirections(28.61, 77.21, NIGHT).get("polaris")!);
    expect(Math.abs(p.elevation - 28.61)).toBeLessThan(0.8);
    expect(Math.min(p.azimuth, 360 - p.azimuth)).toBeLessThan(1);
  });

  it("has Orion high in the south at midnight in December, below the horizon at noon", () => {
    const orion = angles(starDirections(28.61, 77.21, NIGHT).get("alnilam")!);
    expect(orion.azimuth).toBeGreaterThan(150);
    expect(orion.azimuth).toBeLessThan(215);
    expect(orion.elevation).toBeGreaterThan(50);
    const noon = starDirections(28.61, 77.21, new Date("2026-12-25T06:30:00Z"));
    expect(noon.get("alnilam")![2]).toBeLessThan(0);
  });

  it("agrees with the sun: Spica stands beside it in mid October", () => {
    // The sun passes about 2 degrees north of Spica on 16-17 October every year.
    const t = new Date("2026-10-17T06:00:00Z");
    const sun = solarPosition(10, 77, t);
    const spica = starDirections(10, 77, t).get("spica")!;
    const s = direction(sun.azimuth, sun.elevation);
    const cos = s[0] * spica[0] + s[1] * spica[1] + s[2] * spica[2];
    expect((Math.acos(cos) * 180) / Math.PI).toBeLessThan(3);
  });

  it("shows nothing by day and names constellations at night", () => {
    expect(nightSky(28.61, 77.21, new Date("2026-12-25T06:30:00Z"), clear)).toBeNull();
    const dark = nightSky(28.61, 77.21, new Date("2026-12-10T18:30:00Z"), clear)!;
    expect(dark.names.map((n) => n.name)).toContain("Orion");
    expect(dark.clear).toBe(1);
  });

  it("loses faint stars to twilight and moonlight", () => {
    expect(faintestMagnitude(-20, -5, 1)).toBe(6);
    expect(faintestMagnitude(-20, 60, 1)).toBeLessThan(4.3);
    expect(faintestMagnitude(-6, -5, 0)).toBeCloseTo(0.5);
    expect(faintestMagnitude(-4, -5, 0)).toBeLessThan(0);
  });

  it("hides every star, line and name behind solid cloud", () => {
    const sky = nightSky(28.61, 77.21, NIGHT, () => 0.1)!;
    expect(sky.stars).toHaveLength(0);
    expect(sky.lines).toHaveLength(0);
    expect(sky.names).toHaveLength(0);
    expect(sky.clear).toBeCloseTo(0.1);
  });
});

describe("sight lines through the forecast", () => {
  const [nx, ny] = [21, 21];
  const levels = Array.from({ length: 21 }, (_, k) => k * 500);
  const grid = (rh: number, cloudy: (x: number, k: number) => boolean) => {
    const lat = new Float32Array(nx * ny).map((_, i) => 28 + 0.05 * Math.floor(i / nx));
    const lon = new Float32Array(nx * ny).map((_, i) => 77 + 0.05 * (i % nx));
    const fraction = new Float32Array(nx * ny * levels.length);
    for (let i = 0; i < fraction.length; i++)
      if (cloudy(i % nx, Math.floor(i / (nx * ny)))) fraction[i] = 1;
    const none = new Float32Array(fraction.length);
    return syntheticVolume(nx, ny, levels, {
      lat,
      lon,
      cloud_water: none,
      cloud_ice: none,
      cloud_fraction: fraction,
      rh2: new Float32Array(nx * ny).fill(rh),
      terrain: new Float32Array(nx * ny),
    });
  };
  const up = direction(0, 90);

  it("is open under a clear sky and shut under overcast", () => {
    expect(
      sightlines(
        grid(50, () => false),
        28.5,
        77.5,
      )!(up),
    ).toBeCloseTo(1);
    expect(
      sightlines(
        grid(50, (_, k) => k >= 3 && k <= 6),
        28.5,
        77.5,
      )!(up),
    ).toBeLessThan(0.05);
  });

  it("sees a clear patch beside the cloud", () => {
    const see = sightlines(
      grid(50, (x, k) => x > 11 && k >= 3 && k <= 6),
      28.5,
      77.5,
    )!;
    expect(see(direction(90, 15))).toBeLessThan(0.05); // cloud to the east
    expect(see(direction(270, 15))).toBeCloseTo(1);
  });

  it("is dim through ground fog, most of all near the horizon", () => {
    const see = sightlines(
      grid(100, () => false),
      28.5,
      77.5,
    )!;
    expect(see(up)).toBeLessThan(0.35);
    expect(see(direction(0, 30))).toBeLessThan(0.1);
  });

  it("has no answer outside the forecast's area", () => {
    expect(
      sightlines(
        grid(50, () => false),
        40,
        77.5,
      ),
    ).toBeNull();
  });
});

it("sets stars behind hills", () => {
  const hills = new Float32Array(HORIZON_STEPS);
  hills.fill(20, 25, 36); // around east
  expect(aboveHills(direction(90, 10), hills)).toBe(false);
  expect(aboveHills(direction(90, 25), hills)).toBe(true);
  expect(aboveHills(direction(270, 10), hills)).toBe(true);
});
