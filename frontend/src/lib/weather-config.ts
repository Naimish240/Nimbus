export type ModelId =
  | "gfs_seamless"
  | "ecmwf_ifs025"
  | "icon_seamless"
  | "gem_seamless"
  | "meteofrance_seamless";

export const MODELS: { id: ModelId; label: string; agency: string; res: string }[] = [
  { id: "gfs_seamless", label: "NOAA GFS", agency: "NOAA / NCEP", res: "0.11–0.25°" },
  { id: "ecmwf_ifs025", label: "ECMWF IFS", agency: "ECMWF open data", res: "0.25°" },
  { id: "icon_seamless", label: "DWD ICON", agency: "Deutscher Wetterdienst", res: "0.02–0.11°" },
  { id: "gem_seamless", label: "GEM", agency: "Env. Canada", res: "0.09–0.15°" },
  { id: "meteofrance_seamless", label: "ARPEGE / AROME", agency: "Météo-France", res: "0.01–0.1°" },
];

export type VariableId = "temperature_2m" | "wind_speed_10m" | "precipitation" | "cloud_cover";

export const VARIABLES: {
  id: VariableId;
  label: string;
  unit: string;
  domain: [number, number];
  stops: [number, string][];
}[] = [
  {
    id: "temperature_2m",
    label: "Temperature 2m",
    unit: "°C",
    domain: [-40, 45],
    stops: [
      [0, "#2b0f54"],
      [0.2, "#2a6bb5"],
      [0.4, "#4bc0c8"],
      [0.55, "#8fd66f"],
      [0.7, "#f7d354"],
      [0.85, "#f08e3a"],
      [1, "#c62828"],
    ],
  },
  {
    id: "wind_speed_10m",
    label: "Wind speed 10m",
    unit: "km/h",
    domain: [0, 90],
    stops: [
      [0, "#0b2545"],
      [0.25, "#1d6fa5"],
      [0.5, "#38c5b3"],
      [0.75, "#f4d35e"],
      [1, "#ee6c4d"],
    ],
  },
  {
    id: "precipitation",
    label: "Precipitation",
    unit: "mm/h",
    domain: [0, 12],
    stops: [
      [0, "#0a1a2f"],
      [0.15, "#1b5e8a"],
      [0.4, "#28a3c9"],
      [0.7, "#6ee7b7"],
      [1, "#e879f9"],
    ],
  },
  {
    id: "cloud_cover",
    label: "Cloud cover",
    unit: "%",
    domain: [0, 100],
    stops: [
      [0, "#0d2038"],
      [0.5, "#5b7c99"],
      [1, "#f1f5f9"],
    ],
  },
];

export type RegionId = "global" | "europe" | "north_america" | "asia" | "africa" | "south_america" | "oceania";

export const REGIONS: {
  id: RegionId;
  label: string;
  bbox: [number, number, number, number]; // west, south, east, north
}[] = [
  { id: "global", label: "Global", bbox: [-180, -60, 180, 75] },
  { id: "europe", label: "Europe", bbox: [-25, 34, 45, 70] },
  { id: "north_america", label: "North America", bbox: [-135, 20, -55, 62] },
  { id: "asia", label: "Asia", bbox: [60, 5, 145, 55] },
  { id: "africa", label: "Africa", bbox: [-18, -35, 52, 37] },
  { id: "south_america", label: "South America", bbox: [-82, -55, -34, 13] },
  { id: "oceania", label: "Oceania", bbox: [110, -47, 180, -8] },
];

export function colorScale(stops: [number, string][], t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t));
  let a: [number, string] = stops[0] ?? [0, "#000000"];
  let b: [number, string] = stops[stops.length - 1] ?? a;
  for (let i = 0; i < stops.length - 1; i++) {
    const s0 = stops[i]!;
    const s1 = stops[i + 1]!;
    if (x >= s0[0] && x <= s1[0]) {
      a = s0;
      b = s1;
      break;
    }
  }
  const span = b[0] - a[0] || 1;
  const f = (x - a[0]) / span;
  const ca = hexToRgb(a[1]);
  const cb = hexToRgb(b[1]);
  return [
    Math.round(ca[0] + (cb[0] - ca[0]) * f),
    Math.round(ca[1] + (cb[1] - ca[1]) * f),
    Math.round(ca[2] + (cb[2] - ca[2]) * f),
  ];
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}
