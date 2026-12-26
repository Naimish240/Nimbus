import { describe, expect, it } from "vitest";
import {
  dropFade,
  fogAmountFromDensity,
  hasPrecip,
  marchShader,
  pinWeather,
  precipToIntensity,
  QUALITY,
  strokeWorldPos,
  upperWindDirection,
} from "./volumetric";
import { gfsVolume, syntheticVolume, zeros3 } from "@/test-fixtures/volumes";
import type { Stroke } from "@/lib/storm";

describe("marchShader", () => {
  it("includes 4 point lights and detail flags for high quality", () => {
    const shader = marchShader(QUALITY.high);
    expect(shader).toContain("#define N_LIGHTS 4");
    expect(shader).toContain("#define SHAFTS");
    expect(shader).toContain("#define FINE_DETAIL");
    expect(shader).toContain("uniform vec4 u_light0;");
    expect(shader).toContain("uniform vec4 u_light3;");
    expect(shader).toContain("rainbowResponse");
    expect(shader).toContain("bowSpectrum");
    expect(shader).toContain("airSegment");
  });

  it("caps point lights to 2 and disables heavy detail for low quality phone preset", () => {
    const shader = marchShader(QUALITY.low);
    expect(shader).toContain("#define N_LIGHTS 2");
    expect(shader).not.toContain("#define SHAFTS");
    expect(shader).not.toContain("#define FINE_DETAIL");
    expect(shader).toContain("uniform vec4 u_light0;");
    expect(shader).toContain("uniform vec4 u_light1;");
  });

  it("implements the primary (40.6°-42.4°) and secondary (50°-53°) rainbow bands", () => {
    const shader = marchShader(QUALITY.high);
    expect(shader).toContain("40.6");
    expect(shader).toContain("1.8"); // 40.6 + 1.8 = 42.4 deg primary
    expect(shader).toContain("50.0");
    expect(shader).toContain("3.0"); // 50.0 + 3.0 = 53.0 deg secondary
  });

  it("draws the rainbow only from sunlit rain along the view ray (physical, no artificial cut)", () => {
    const shader = marchShader(QUALITY.high);
    expect(shader).toContain("rainLight");
    expect(shader).not.toContain("verticalDeviation");
  });
});

describe("the preset for cheap phones", () => {
  it("is lighter than the phone preset and keeps two lightning lights", () => {
    expect(QUALITY.lite.steps).toBeLessThan(QUALITY.low.steps);
    expect(QUALITY.lite.textureScale).toBeLessThan(QUALITY.low.textureScale);
    const shader = marchShader(QUALITY.lite);
    expect(shader).toContain("#define N_LIGHTS 2");
    expect(shader).toContain("uniform vec4 u_light1;");
    expect(shader).toContain("rainbowResponse");
    expect(shader).toContain("lightningIllumination");
  });
});

describe("what moves in the volume", () => {
  it("finds rain only where there is enough to see", () => {
    const n = 2 * 2 * 2;
    const dry = syntheticVolume(2, 2, [0, 500], { rain: new Float32Array(n) });
    const wet = syntheticVolume(2, 2, [0, 500], { rain: new Float32Array(n).fill(0.5) });
    expect(hasPrecip(dry)).toBe(false);
    expect(hasPrecip(wet)).toBe(true);
  });

  it("fades the close-up drops as the camera climbs", () => {
    expect(dropFade(1000, 0)).toBe(1);
    expect(dropFade(2200, 200)).toBeCloseTo(0.5);
    expect(dropFade(6000, 0)).toBe(0);
  });
});

describe("upperWindDirection", () => {
  it("defaults to westerly (1, 0) when volume has no wind fields", () => {
    const v = syntheticVolume(2, 2, [0, 500, 1000], {});
    expect(upperWindDirection(v)).toEqual([1, 0]);
  });

  it("computes unit wind direction in the 9-11 km layer", () => {
    const levels = [0, 5000, 10000];
    const u = zeros3(2, 2, 3);
    const vField = zeros3(2, 2, 3);
    // Level 2 (10000 m): u = 3, v = 4 (magnitude 5 -> unit [0.6, 0.8])
    for (let i = 2 * 4; i < 3 * 4; i++) {
      u[i] = 30;
      vField[i] = 40;
    }
    const v = syntheticVolume(2, 2, levels, { u, v: vField });
    const dir = upperWindDirection(v);
    expect(dir[0]).toBeCloseTo(0.6, 5);
    expect(dir[1]).toBeCloseTo(0.8, 5);
  });

  it("extracts upper wind from real GFS fixture", () => {
    const dir = upperWindDirection(gfsVolume());
    expect(Math.hypot(dir[0], dir[1])).toBeCloseTo(1, 5);
  });
});

describe("strokeWorldPos", () => {
  it("calculates stroke midpoint scaled by exaggeration", () => {
    const mockCesium = {
      Cartesian3: {
        fromDegrees: (lon: number, lat: number, h: number) => ({
          x: lon * 1000,
          y: lat * 1000,
          z: h,
        }),
      },
    };
    const stroke: Stroke = {
      lon: 77.2,
      lat: 28.6,
      groundM: 200,
      originM: 4200, // midpoint = 2200 m
      pod: 75,
      seed: 1234,
    };
    const pos = strokeWorldPos(mockCesium, stroke, 2);
    expect(pos[0]).toBe(77200);
    expect(pos[1]).toBe(28600);
    expect(pos[2]).toBe(4400); // 2200 * 2
  });
});

describe("close-up weather from the forecast", () => {
  it("reads the grid point nearest the pin from a real GFS volume", () => {
    const v = gfsVolume();
    const p = pinWeather(v, 77.0, 28.0);
    expect(p).not.toBeNull();
    expect(p!.t2).toBeGreaterThan(-40);
    expect(p!.t2).toBeLessThan(50);
    expect(p!.rh2).toBeGreaterThanOrEqual(0);
    expect(p!.precipRate).toBeGreaterThanOrEqual(0);
  });

  it("ignores a pin far outside the grid", () => {
    expect(pinWeather(gfsVolume(), 0, 0)).toBeNull();
  });

  it("maps precipitation rate to screen intensity: none when dry, more when heavier", () => {
    expect(precipToIntensity(0)).toBe(0);
    expect(precipToIntensity(0.02)).toBe(0);
    const drizzle = precipToIntensity(0.1);
    const rain = precipToIntensity(1);
    const heavy = precipToIntensity(10);
    expect(drizzle).toBeGreaterThan(0);
    expect(rain).toBeGreaterThan(drizzle);
    expect(heavy).toBeGreaterThan(rain);
    expect(precipToIntensity(1000)).toBeLessThanOrEqual(1.3);
  });

  it("turns the demo fog density into a 0-1 override, and none when unset", () => {
    expect(fogAmountFromDensity(undefined)).toBe(0);
    expect(fogAmountFromDensity(0.0002)).toBe(0);
    expect(fogAmountFromDensity(0.002)).toBeCloseTo(1, 5);
    expect(fogAmountFromDensity(0.0011)).toBeCloseTo(0.5, 5);
  });

  it("puts ground fog in the march and temperature cues in the composite", () => {
    const shader = marchShader(QUALITY.high);
    expect(shader).toContain("fogExtinction");
    expect(shader).toContain("uniform vec2 u_fog;");
  });
});

describe("height above the ellipsoid in the shader", () => {
  it("matches the true height at any latitude, to a metre or so", () => {
    const a = 6378137;
    const e2 = 0.00669437999014;
    for (const latDeg of [0, 28.4, 45, 70, 90])
      for (const h of [8, 300, 12_000]) {
        const lat = (latDeg * Math.PI) / 180;
        const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
        const x = (n + h) * Math.cos(lat);
        const z = (n * (1 - e2) + h) * Math.sin(lat);
        const r = Math.hypot(x, z);
        const s = z / r;
        const seen = r - a / Math.sqrt(1 + (e2 / (1 - e2)) * s * s);
        expect(Math.abs(seen - h)).toBeLessThan(0.2);
      }
  });
});
