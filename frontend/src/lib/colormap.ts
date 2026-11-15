/** Colour ramps shared by the heatmap textures and the legend, so the two cannot disagree. */

export type RGB = [number, number, number];
export interface Stop {
  at: number; // physical value
  color: RGB;
}
export interface ColorMap {
  id: string;
  title: string;
  units: string;
  stops: Stop[];
  /** Values to label under the legend bar. */
  ticks: number[];
  /** Fields below this are fully transparent (rain). */
  clearBelow?: number;
  /** Spacing of the ramp: `sqrt` gives small values more room (rain rates span two decades). */
  scale?: "linear" | "sqrt";
}

export const TEMPERATURE: ColorMap = {
  id: "temp",
  title: "2 m temperature",
  units: "°C",
  stops: [
    { at: -20, color: [49, 54, 149] },
    { at: -5, color: [69, 117, 180] },
    { at: 5, color: [116, 173, 209] },
    { at: 15, color: [254, 224, 144] },
    { at: 25, color: [244, 109, 67] },
    { at: 35, color: [215, 48, 39] },
    { at: 45, color: [165, 0, 38] },
  ],
  ticks: [-20, -5, 5, 15, 25, 35, 45],
};

export const HUMIDITY: ColorMap = {
  id: "humidity",
  title: "2 m relative humidity",
  units: "%",
  stops: [
    { at: 0, color: [166, 97, 26] },
    { at: 30, color: [223, 194, 125] },
    { at: 55, color: [245, 245, 245] },
    { at: 75, color: [128, 205, 193] },
    { at: 100, color: [1, 102, 94] },
  ],
  ticks: [0, 30, 55, 75, 100],
};

export const PRECIPITATION: ColorMap = {
  id: "rain",
  title: "Precipitation rate",
  units: "mm/h",
  stops: [
    { at: 0.1, color: [125, 211, 252] },
    { at: 0.5, color: [52, 211, 153] },
    { at: 2, color: [250, 204, 21] },
    { at: 6, color: [239, 68, 68] },
    { at: 20, color: [168, 85, 247] },
  ],
  ticks: [0.1, 0.5, 2, 6, 20],
  clearBelow: 0.05,
  scale: "sqrt",
};

export const WIND_SPEED: ColorMap = {
  id: "wind",
  title: "Wind speed",
  units: "m/s",
  stops: [
    { at: 0, color: [52, 211, 153] },
    { at: 10, color: [56, 189, 248] },
    { at: 20, color: [250, 204, 21] },
    { at: 35, color: [244, 63, 94] },
    { at: 55, color: [192, 38, 211] },
  ],
  ticks: [0, 10, 20, 35, 55],
};

/** Position of a value along the ramp (the legend and the texture use the same spacing). */
export function rampPosition(map: ColorMap, value: number): number {
  return map.scale === "sqrt" ? Math.sqrt(Math.max(0, value)) : value;
}

/** Colour for a value, linearly interpolated between stops and clamped at the ends. */
export function colorAt(map: ColorMap, value: number): RGB {
  const stops = map.stops;
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  if (value <= first.at) return first.color;
  if (value >= last.at) return last.color;
  const p = rampPosition(map, value);
  for (let i = 1; i < stops.length; i++) {
    const hi = stops[i]!;
    if (value <= hi.at) {
      const lo = stops[i - 1]!;
      const a = rampPosition(map, lo.at);
      const t = (p - a) / (rampPosition(map, hi.at) - a);
      return [
        Math.round(lo.color[0] + (hi.color[0] - lo.color[0]) * t),
        Math.round(lo.color[1] + (hi.color[1] - lo.color[1]) * t),
        Math.round(lo.color[2] + (hi.color[2] - lo.color[2]) * t),
      ];
    }
  }
  return last.color;
}

/** A CSS `linear-gradient` that matches the map, positioned by value. */
export function cssGradient(map: ColorMap): string {
  const lo = rampPosition(map, map.stops[0]!.at);
  const hi = rampPosition(map, map.stops[map.stops.length - 1]!.at);
  const parts = map.stops.map(
    (s) =>
      `rgb(${s.color.join(",")}) ${(((rampPosition(map, s.at) - lo) / (hi - lo)) * 100).toFixed(1)}%`,
  );
  return `linear-gradient(to right, ${parts.join(", ")})`;
}

export function cssColor(c: RGB, alpha = 1): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}
