import { describe, expect, it } from "vitest";
import {
  colorAt,
  cssGradient,
  HUMIDITY,
  PRECIPITATION,
  rampPosition,
  TEMPERATURE,
  WIND_SPEED,
} from "@/lib/colormap";

describe("colorAt", () => {
  it("returns the stop colour at a stop and clamps outside the range", () => {
    expect(colorAt(TEMPERATURE, 15)).toEqual([254, 224, 144]);
    expect(colorAt(TEMPERATURE, -100)).toEqual(TEMPERATURE.stops[0]!.color);
    expect(colorAt(TEMPERATURE, 100)).toEqual(TEMPERATURE.stops.at(-1)!.color);
  });

  it("interpolates halfway between two stops", () => {
    const [r] = colorAt(HUMIDITY, 15); // halfway between 0 % and 30 %
    expect(r).toBe(Math.round((166 + 223) / 2));
  });

  it("gives rain more room at the low end (sqrt spacing)", () => {
    // 2 mm/h is a quarter of the way up a linear 0-20 ramp but about a third of the way up sqrt spacing
    const lo = rampPosition(PRECIPITATION, 0.1);
    const hi = rampPosition(PRECIPITATION, 20);
    expect((rampPosition(PRECIPITATION, 2) - lo) / (hi - lo)).toBeGreaterThan(0.25);
  });
});

describe("cssGradient", () => {
  it("lists every stop, first at 0 % and last at 100 %", () => {
    for (const map of [TEMPERATURE, HUMIDITY, PRECIPITATION, WIND_SPEED]) {
      const css = cssGradient(map);
      expect(css.match(/rgb\(/g)).toHaveLength(map.stops.length);
      expect(css).toContain(" 0.0%");
      expect(css).toContain("100.0%");
    }
  });
});
