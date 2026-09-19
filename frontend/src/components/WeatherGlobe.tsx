import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { loadCesium } from "@/lib/cesium-loader";
import { X, Sparkles, Thermometer } from "lucide-react";

export type LayerToggles = {
  clouds: boolean;
  rain: boolean;
  temp: boolean;
  humidity: boolean;
  wind: boolean;
  visibility: boolean;
  roads: boolean;
};

export type WeatherFeature = { kind: string; distance: string; value: string; movement: string };
type WindLevelGrid = { hpa: number; u: number[][]; v: number[][] };

type Props = {
  hour: number;
  visibility: boolean;
  entry?: { lon: number; lat: number };
  layerToggles?: LayerToggles;
  heatmapIntensity?: number;
  onFeature: (feature: WeatherFeature | null) => void;
  onLocation: (coordinates: { lon: number; lat: number }) => void;
  onCameraMove?: (altitude: number, azimuth: number, tilt: number) => void;
  forecastData?: any[] | null;
  windLevels?: WindLevelGrid[];
  gridLats?: number[];
  gridLons?: number[];
  pointWeather?: any | null;
  currentTime?: Date;
  onOpenSounding?: () => void;
};

export type NavigationAction = "forward" | "back" | "left" | "right" | "up" | "down";
export type WeatherGlobeHandle = {
  setNavigation: (action: NavigationAction, active: boolean) => void;
  nudge: (action: NavigationAction) => void;
  setAltitude: (meters: number) => void;
  setAzimuth: (degrees: number) => void;
  setTilt: (degrees: number) => void;
  recenter: () => void;
};

const IMAGERY_URL =
  import.meta.env["VITE_IMAGERY_URL"] ||
  "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/GoogleMapsCompatible/{TileMatrix}/{TileRow}/{TileCol}.jpg";
const TERRAIN_URL =
  import.meta.env["VITE_TERRAIN_URL"] ||
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";
const CENTER = { lon: 78.96, lat: 20.59 };

function bilinearInterp(grid: number[][], lats: number[], lons: number[], lat: number, lon: number): number {
  if (!lats.length || !lons.length || !grid.length) return 0;
  const nl = ((lon % 360) + 360) % 360;
  let iLo = Math.max(0, lats.length - 2);
  for (let i = 0; i < lats.length - 1; i++) {
    if ((lats[i]! >= lat) !== (lats[i + 1]! >= lat)) { iLo = i; break; }
  }
  let jLo = 0;
  for (let j = 0; j < lons.length - 1; j++) {
    if (lons[j]! <= nl && lons[j + 1]! >= nl) { jLo = j; break; }
  }
  const iHi = Math.min(iLo + 1, lats.length - 1), jHi = Math.min(jLo + 1, lons.length - 1);
  const ty = lats[iLo] === lats[iHi] ? 0 : (lat - lats[iLo]!) / (lats[iHi]! - lats[iLo]!);
  const tx = lons[jLo] === lons[jHi] ? 0 : (nl - lons[jLo]!) / (lons[jHi]! - lons[jLo]!);
  return (grid[iLo]?.[jLo] ?? 0)*(1-ty)*(1-tx) + (grid[iLo]?.[jHi] ?? 0)*(1-ty)*tx
       + (grid[iHi]?.[jLo] ?? 0)*ty*(1-tx)   + (grid[iHi]?.[jHi] ?? 0)*ty*tx;
}

// ── Build Precipitation Heatmap Canvas ──────────────────────────────────────────
function buildPrecipCanvas(
  forecastData: any[] | null,
  center: { lon: number; lat: number },
  radiusDeg = 0.35,
  fallbackVal?: number
) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, 512, 512);

  const minLon = center.lon - radiusDeg;
  const maxLon = center.lon + radiusDeg;
  const minLat = center.lat - radiusDeg;
  const maxLat = center.lat + radiusDeg;

  let points: Array<{ x: number; y: number; val: number }> = [];

  if (forecastData && forecastData.length > 0) {
    for (const pt of forecastData) {
      if (pt.lon >= minLon && pt.lon <= maxLon && pt.lat >= minLat && pt.lat <= maxLat) {
        const x = ((pt.lon - minLon) / (maxLon - minLon)) * 512;
        const y = (1 - (pt.lat - minLat) / (maxLat - minLat)) * 512;
        points.push({ x, y, val: pt.precip ?? 0 });
      }
    }
  }

  if (points.length === 0 && fallbackVal !== undefined && fallbackVal > 0) {
    points.push({ x: 256, y: 256, val: fallbackVal });
  }

  if (points.length === 0) return canvas;

  for (const pt of points) {
    const val = pt.val;
    if (val < 0.05) continue;
    const r = Math.max(35, Math.min(120, 40 + val * 12));
    const g = ctx.createRadialGradient(pt.x, pt.y, 2, pt.x, pt.y, r);

    if (val < 0.5) {
      g.addColorStop(0, "rgba(14, 165, 233, 0.75)");
      g.addColorStop(0.5, "rgba(14, 165, 233, 0.35)");
      g.addColorStop(1, "rgba(14, 165, 233, 0)");
    } else if (val < 2.0) {
      g.addColorStop(0, "rgba(16, 185, 129, 0.85)");
      g.addColorStop(0.5, "rgba(14, 165, 233, 0.4)");
      g.addColorStop(1, "rgba(16, 185, 129, 0)");
    } else if (val < 6.0) {
      g.addColorStop(0, "rgba(234, 179, 8, 0.9)");
      g.addColorStop(0.5, "rgba(16, 185, 129, 0.5)");
      g.addColorStop(1, "rgba(234, 179, 8, 0)");
    } else {
      g.addColorStop(0, "rgba(239, 68, 68, 0.95)");
      g.addColorStop(0.5, "rgba(234, 179, 8, 0.6)");
      g.addColorStop(1, "rgba(239, 68, 68, 0)");
    }

    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fill();

    // Isohyet Contour Lines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Precip Value Badge
    const tagText = `${val.toFixed(1)}mm`;
    ctx.font = "bold 12px monospace";
    const tw = ctx.measureText(tagText).width;
    const boxW = tw + 12;
    const boxH = 18;

    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.7)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pt.x - boxW / 2, pt.y - boxH / 2, boxW, boxH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#38bdf8";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, pt.x, pt.y + 0.5);
  }

  return canvas;
}

// ── Build Temperature Heatmap Canvas ──────────────────────────────────────────
function buildTempCanvas(
  forecastData: any[] | null,
  center: { lon: number; lat: number },
  radiusDeg = 0.35,
  fallbackVal?: number
) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, 512, 512);

  const minLon = center.lon - radiusDeg;
  const maxLon = center.lon + radiusDeg;
  const minLat = center.lat - radiusDeg;
  const maxLat = center.lat + radiusDeg;

  let points: Array<{ x: number; y: number; val: number }> = [];

  if (forecastData && forecastData.length > 0) {
    for (const pt of forecastData) {
      const val = pt.temp ?? pt.t2m;
      if (pt.lon >= minLon && pt.lon <= maxLon && pt.lat >= minLat && pt.lat <= maxLat && val !== undefined) {
        const x = ((pt.lon - minLon) / (maxLon - minLon)) * 512;
        const y = (1 - (pt.lat - minLat) / (maxLat - minLat)) * 512;
        points.push({ x, y, val });
      }
    }
  }

  if (points.length === 0 && fallbackVal !== undefined) {
    points.push({ x: 256, y: 256, val: fallbackVal });
  }

  if (points.length === 0) return canvas;

  for (const pt of points) {
    const t = pt.val;
    const r = points.length === 1 ? 260 : 130;
    const g = ctx.createRadialGradient(pt.x, pt.y, 2, pt.x, pt.y, r);

    let col = "rgba(59, 130, 246, 0.75)";
    if (t < 0) col = "rgba(30, 58, 138, 0.85)";
    else if (t < 12) col = "rgba(6, 182, 212, 0.75)";
    else if (t < 22) col = "rgba(34, 197, 94, 0.75)";
    else if (t < 30) col = "rgba(234, 179, 8, 0.85)";
    else col = "rgba(239, 68, 68, 0.9)";

    g.addColorStop(0, col);
    g.addColorStop(0.5, col.replace(/[\d\.]+\)$/, "0.38)"));
    g.addColorStop(1, "rgba(0,0,0,0)");

    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fill();

    // Isothermal Contour Lines (Dashed concentric isolines)
    ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * 0.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 1.0;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * 0.82, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Temperature Numerical Pill Badge
    const tagText = `${t.toFixed(1)}°C`;
    ctx.font = "bold 13px monospace";
    const tw = ctx.measureText(tagText).width;
    const boxW = tw + 14;
    const boxH = 20;

    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.strokeStyle = t >= 30 ? "rgba(239, 68, 68, 0.8)" : t >= 22 ? "rgba(234, 179, 8, 0.8)" : "rgba(56, 189, 248, 0.8)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(pt.x - boxW / 2, pt.y - boxH / 2, boxW, boxH, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = t >= 30 ? "#fca5a5" : t >= 22 ? "#fde047" : "#7dd3fc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, pt.x, pt.y + 0.5);
  }

  return canvas;
}

// ── Build Relative Humidity Heatmap Canvas ────────────────────────────────────
function buildHumidityCanvas(
  forecastData: any[] | null,
  center: { lon: number; lat: number },
  radiusDeg = 0.35,
  fallbackVal?: number
) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, 512, 512);

  const minLon = center.lon - radiusDeg;
  const maxLon = center.lon + radiusDeg;
  const minLat = center.lat - radiusDeg;
  const maxLat = center.lat + radiusDeg;

  let points: Array<{ x: number; y: number; val: number }> = [];

  if (forecastData && forecastData.length > 0) {
    for (const pt of forecastData) {
      const val = pt.rh ?? pt.humidity;
      if (pt.lon >= minLon && pt.lon <= maxLon && pt.lat >= minLat && pt.lat <= maxLat && val !== undefined) {
        const x = ((pt.lon - minLon) / (maxLon - minLon)) * 512;
        const y = (1 - (pt.lat - minLat) / (maxLat - minLat)) * 512;
        points.push({ x, y, val });
      }
    }
  }

  if (points.length === 0 && fallbackVal !== undefined) {
    points.push({ x: 256, y: 256, val: fallbackVal });
  }

  if (points.length === 0) return canvas;

  for (const pt of points) {
    const rh = pt.val;
    const r = points.length === 1 ? 260 : 130;
    const g = ctx.createRadialGradient(pt.x, pt.y, 2, pt.x, pt.y, r);

    let col = "rgba(245, 158, 11, 0.65)";
    if (rh >= 80) col = "rgba(147, 51, 234, 0.85)";
    else if (rh >= 60) col = "rgba(37, 99, 235, 0.8)";
    else if (rh >= 40) col = "rgba(6, 182, 212, 0.75)";

    g.addColorStop(0, col);
    g.addColorStop(0.5, col.replace(/[\d\.]+\)$/, "0.35)"));
    g.addColorStop(1, "rgba(0,0,0,0)");

    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fill();

    // Isohume Contour Lines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Humidity Value Badge
    const tagText = `${Math.round(rh)}%`;
    ctx.font = "bold 12px monospace";
    const tw = ctx.measureText(tagText).width;
    const boxW = tw + 12;
    const boxH = 18;

    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.strokeStyle = "rgba(167, 139, 250, 0.7)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pt.x - boxW / 2, pt.y - boxH / 2, boxW, boxH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#c084fc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, pt.x, pt.y + 0.5);
  }

  return canvas;
}

// ── Build Cloud Canopy Canvas ─────────────────────────────────────────────────
function buildCloudCanopyCanvas(cloudCoverPct: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, 1024, 1024);
  const fraction = Math.max(0, Math.min(1, cloudCoverPct / 100));
  if (fraction < 0.03) return canvas;
  const cloudAlpha = fraction * 0.85;

  const count = Math.round(fraction * 100);

  for (let i = 0; i < count; i++) {
    const x = Math.random() * 1024;
    const y = Math.random() * 1024;
    const rx = 140 + Math.random() * 240;
    const ry = 90 + Math.random() * 150;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.random() * Math.PI);
    ctx.scale(1, ry / rx);

    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    g.addColorStop(0, `rgba(255, 255, 255, ${0.8 * cloudAlpha})`);
    g.addColorStop(0.35, `rgba(240, 245, 250, ${0.5 * cloudAlpha})`);
    g.addColorStop(0.75, `rgba(215, 225, 235, ${0.18 * cloudAlpha})`);
    g.addColorStop(1, "rgba(215, 225, 235, 0)");

    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  return canvas;
}

async function addOSMBuildings(viewer: any, Cesium: any) {
  try {
    Cesium.Ion.defaultAccessToken = import.meta.env["VITE_CESIUM_ION_TOKEN"] || "";
    const b = await Cesium.createOsmBuildingsAsync();
    b.style = new Cesium.Cesium3DTileStyle({
      color: "color('#f8fafc', 0.95)"
    });
    if (!viewer.isDestroyed?.()) viewer.scene.primitives.add(b);
  } catch (e) {
    console.error("OSM Buildings load error:", e);
  }
}

const defaultLayerToggles: LayerToggles = {
  clouds: true,
  rain: true,
  temp: false,
  humidity: false,
  wind: true,
  visibility: true,
  roads: false,
};

const WeatherGlobe = forwardRef<WeatherGlobeHandle, Props>(function WeatherGlobe(
  {
    hour,
    visibility,
    entry,
    layerToggles = defaultLayerToggles,
    heatmapIntensity = 0.60,
    onFeature,
    onLocation,
    onCameraMove,
    forecastData,
    windLevels,
    gridLats,
    gridLons,
    pointWeather,
    currentTime,
    onOpenSounding,
  },
  ref,
) {
  const entryRef = useRef(entry ?? CENTER);
  useEffect(() => {
    entryRef.current = entry ?? CENTER;
  }, [entry]);

  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<any>(null);
  const cesiumRef = useRef<any>(null);
  const cesiumReadyRef = useRef(false);

  // Floating tooltip screen coordinates & comprehensive data state
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number; show: boolean }>({
    x: 0,
    y: 0,
    show: false,
  });
  const [tooltipMinimized, setTooltipMinimized] = useState(false);
  const [userRainbow, setUserRainbow] = useState<boolean | null>(null);
  const [userLightning, setUserLightning] = useState<boolean | null>(null);
  const userRainbowRef = useRef<boolean | null>(null);
  userRainbowRef.current = userRainbow;
  const userLightningRef = useRef<boolean | null>(null);
  userLightningRef.current = userLightning;

  const [tooltipData, setTooltipData] = useState<{
    rain: number;
    temp: number;
    humidity: number;
    clouds: number;
    vis: number;
    windSpd: number;
    windDir: string;
    lightningPoD: number;
    rainbowPoD: number;
    antisolarAzimuth: number;
    rainbowDirection: string;
  }>(() => {
    const s = pointWeather?.surface;
    const p = pointWeather?.pod;
    if (s) {
      const u = s.u10 ?? 0;
      const v = s.v10 ?? 0;
      const speedKmh = Math.round(Math.hypot(u, v) * 3.6);
      const dirDeg = Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360);
      const asAz = Math.round(p?.rainbow?.antisolar_azimuth_deg ?? dirDeg);
      return {
        rain: Number((s.precip ?? 0).toFixed(1)),
        temp: Number((s.t2m ?? 0).toFixed(1)),
        humidity: Math.round(s.rh ?? 0),
        clouds: Math.round(s.clouds ?? 0),
        vis: Number((s.visibility_km ?? 12.4).toFixed(1)),
        windSpd: speedKmh,
        windDir: `${dirDeg}°`,
        lightningPoD: p?.lightning?.pod ?? 0,
        rainbowPoD: p?.rainbow?.pod ?? 0,
        antisolarAzimuth: asAz,
        rainbowDirection: p?.rainbow?.direction_label ?? `${asAz}°`,
      };
    }
    return {
      rain: 0.2,
      temp: 18.5,
      humidity: 65,
      clouds: 68,
      vis: 12.4,
      windSpd: 22,
      windDir: "225°",
      lightningPoD: 15,
      rainbowPoD: 35,
      antisolarAzimuth: 270,
      rainbowDirection: "270°",
    };
  });

  // Live atmospheric variables
  const lw = useRef({
    lon: (entry ?? CENTER).lon,
    lat: (entry ?? CENTER).lat,
    alt: 6200,
    azimuth: 20,
    tilt: -25,
    temp: pointWeather?.surface?.t2m ?? 18.5,
    humidity: pointWeather?.surface?.rh ?? 65,
    precip: pointWeather?.surface?.precip ?? 0.2,
    clouds: pointWeather?.surface?.clouds ?? 68,
    vis: pointWeather?.surface?.visibility_km ?? 12.4,
    u10: pointWeather?.surface?.u10 ?? 5,
    v10: pointWeather?.surface?.v10 ?? 4,
    thunder: false,
    lightningPoD: pointWeather?.pod?.lightning?.pod ?? 15,
    rainbowPoD: pointWeather?.pod?.rainbow?.pod ?? 35,
    antisolarAzimuth: pointWeather?.pod?.rainbow?.antisolar_azimuth_deg ?? 270,
    sunElevation: pointWeather?.pod?.rainbow?.sun_elevation_deg ?? 15,
    phase: 0,
  });

  const pointWeatherRef = useRef(pointWeather);
  pointWeatherRef.current = pointWeather;

  // Sync exact pointWeather metrics to tooltip & 3D state
  useEffect(() => {
    if (!pointWeather) return;
    const s = pointWeather.surface;
    const p = pointWeather.pod;
    if (!s) return;

    const u = s.u10 ?? 0;
    const v = s.v10 ?? 0;
    const speedKmh = Math.round(Math.hypot(u, v) * 3.6);
    const dirDeg = Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360);
    const rainVal = s.precip ?? 0;
    const tempVal = s.t2m ?? 0;
    const rhVal = Math.round(s.rh ?? 0);
    const cloudsVal = Math.round(s.clouds ?? 0);
    const visVal = s.visibility_km ?? 12.4;
    const ltngPoD = p?.lightning?.pod ?? 0;
    const rainPoD = p?.rainbow?.pod ?? 0;
    const asAz = Math.round(p?.rainbow?.antisolar_azimuth_deg ?? dirDeg);
    const dirLabel = p?.rainbow?.direction_label ?? `${asAz}°`;

    lw.current.precip = rainVal;
    lw.current.temp = tempVal;
    lw.current.humidity = rhVal;
    lw.current.clouds = cloudsVal;
    lw.current.vis = visVal;
    lw.current.u10 = u;
    lw.current.v10 = v;
    lw.current.lightningPoD = ltngPoD;
    lw.current.rainbowPoD = rainPoD;
    lw.current.antisolarAzimuth = asAz;

    setTooltipData({
      rain: Number(rainVal.toFixed(1)),
      temp: Number(tempVal.toFixed(1)),
      humidity: rhVal,
      clouds: cloudsVal,
      vis: Number(visVal.toFixed(1)),
      windSpd: speedKmh,
      windDir: `${dirDeg}°`,
      lightningPoD: ltngPoD,
      rainbowPoD: rainPoD,
      antisolarAzimuth: asAz,
      rainbowDirection: dirLabel,
    });
    }, [pointWeather]);

  const isLightningActive =
    userLightning !== null
      ? userLightning
      : Boolean(tooltipData.lightningPoD >= 40 || lw.current?.thunder);

  const isRainbowActive =
    userRainbow !== null
      ? userRainbow
      : Boolean(tooltipData.rainbowPoD >= 40);

  // Camera lock control state
  const cameraState = useRef({
    headingDeg: 20,
    pitchDeg: -25,
    range: 6200,
  });

  // 3D Primitives & Layers
  const cloudCollectionRef = useRef<any>(null);
  const cloudCanopyLayerRef = useRef<any>(null);
  const windArrowsRef = useRef<any[]>([]);
  const scalarHeatmapLayerRef = useRef<any>(null);
  const osmRoadsLayerRef = useRef<any>(null);
  const rainStreaksRef = useRef<any[]>([]);
  const lightningStreaksRef = useRef<any[]>([]);
  const rainbowEntitiesRef = useRef<any[]>([]);
  const markerEntityRef = useRef<any>(null);

  const forecastDataRef = useRef<any[]|null>(null); forecastDataRef.current = forecastData ?? null;
  const windLevelsRef   = useRef<WindLevelGrid[]>([]); windLevelsRef.current = windLevels ?? [];
  const gridLatsRef     = useRef<number[]>([]); gridLatsRef.current = gridLats ?? [];
  const gridLonsRef     = useRef<number[]>([]); gridLonsRef.current = gridLons ?? [];

  const togglesRef = useRef(layerToggles); togglesRef.current = layerToggles;
  const cbRef   = useRef({ onFeature, onLocation }); cbRef.current = { onFeature, onLocation };
  const onCamRef= useRef(onCameraMove); onCamRef.current = onCameraMove;

  // Dynamic Heatmap Opacity Update
  useEffect(() => {
    if (scalarHeatmapLayerRef.current) {
      scalarHeatmapLayerRef.current.alpha = heatmapIntensity;
    }
  }, [heatmapIntensity]);

  // ── Apply Camera Lock ──────────────────────────────────────────────────────
  const updateCameraLock = () => {
    const viewer = viewerRef.current;
    const C = cesiumRef.current;
    if (!viewer || !C || viewer.isDestroyed?.()) return;

    const targetLon = entryRef.current.lon;
    const targetLat = entryRef.current.lat;
    const targetCartesian = C.Cartesian3.fromDegrees(targetLon, targetLat, 0);

    const headingRad = C.Math.toRadians(cameraState.current.headingDeg);
    const pitchRad = C.Math.toRadians(cameraState.current.pitchDeg);
    const range = cameraState.current.range;

    viewer.camera.lookAt(targetCartesian, new C.HeadingPitchRange(headingRad, pitchRad, range));

    if (onCamRef.current) {
      onCamRef.current(range, cameraState.current.headingDeg, cameraState.current.pitchDeg);
    }
  };

  // ── Build Clouds ──────────────────────────────────────────────────────────
  const buildClouds3D = (C: any, viewer: any) => {
    if (cloudCollectionRef.current) {
      try { viewer.scene.primitives.remove(cloudCollectionRef.current); } catch {}
      cloudCollectionRef.current = null;
    }
    if (cloudCanopyLayerRef.current) {
      try { viewer.imageryLayers.remove(cloudCanopyLayerRef.current, true); } catch {}
      cloudCanopyLayerRef.current = null;
    }
    if (!togglesRef.current.clouds) return;

    const center = entryRef.current;
    const cloudCoverPct = lw.current.clouds ?? 0;
    const fraction = Math.max(0, Math.min(1, cloudCoverPct / 100));

    if (fraction >= 0.03) {
      const canopyCanvas = buildCloudCanopyCanvas(cloudCoverPct);
      const radiusDeg = 0.45;
      const minLon = center.lon - radiusDeg;
      const maxLon = center.lon + radiusDeg;
      const minLat = center.lat - radiusDeg;
      const maxLat = center.lat + radiusDeg;

      const provider = new C.SingleTileImageryProvider({
        url: canopyCanvas.toDataURL("image/png"),
        rectangle: C.Rectangle.fromDegrees(minLon, minLat, maxLon, maxLat),
      });

      const layer = viewer.imageryLayers.addImageryProvider(provider);
      layer.alpha = Math.min(0.7, fraction * 0.75);
      cloudCanopyLayerRef.current = layer;
    }

    const clouds = new C.CloudCollection();
    cloudCollectionRef.current = clouds;

    const count = Math.round(fraction * 45);
    if (count === 0) { viewer.scene.primitives.add(clouds); return; }

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const dist = (0.05 + Math.random() * 0.32);
      const lon = center.lon + Math.cos(angle) * dist;
      const lat = center.lat + Math.sin(angle) * dist;
      const alt = 900 + (i % 3) * 350 + Math.random() * 300;

      clouds.add({
        position: C.Cartesian3.fromDegrees(lon, lat, alt),
        scale: new C.Cartesian2(4200 + Math.random() * 3800, 2400 + Math.random() * 2000),
        maximumSize: new C.Cartesian3(9000, 5000, 2200),
        slice: -1.0,
        brightness: 0.88 + Math.random() * 0.1,
      });
    }

    viewer.scene.primitives.add(clouds);
  };

  // ── Build Wind Vector Arrows ──────────────────────────────────────────────
  const buildWindArrows3D = (C: any, viewer: any) => {
    for (const e of windArrowsRef.current) {
      try { viewer.entities.remove(e); } catch {}
    }
    windArrowsRef.current = [];
    if (!togglesRef.current.wind) return;

    const center = entryRef.current;
    const gridDim = 16;
    const span = 0.45;

    for (let i = 0; i < gridDim; i++) {
      for (let j = 0; j < gridDim; j++) {
        const originLon = center.lon - span / 2 + (i / (gridDim - 1)) * span;
        const originLat = center.lat - span / 2 + (j / (gridDim - 1)) * span;

        let u = lw.current.u10;
        let v = lw.current.v10;
        if (windLevelsRef.current.length > 0) {
          const lvl = windLevelsRef.current.find((l) => l.hpa === 850) ?? windLevelsRef.current[0];
          if (lvl) {
            u = bilinearInterp(lvl.u, gridLatsRef.current, gridLonsRef.current, originLat, originLon) || u;
            v = bilinearInterp(lvl.v, gridLatsRef.current, gridLonsRef.current, originLat, originLon) || v;
          }
        }

        const speed = Math.hypot(u, v);
        if (speed < 0.4) continue;

        const dirRad = Math.atan2(v, u);
        const seed = (i * 13 + j * 29) * 0.08;

        const originCarto = C.Cartographic.fromDegrees(originLon, originLat);
        const originGroundH = viewer.scene.globe.getHeight(originCarto) ?? 0;

        let colorHex = "#34d399";
        if (speed > 15) colorHex = "#f43f5e";
        else if (speed > 10) colorHex = "#facc15";
        else if (speed > 5) colorHex = "#38bdf8";

        const strokeLen = Math.max(0.025, Math.min(0.06, speed * 0.004));

        const arrowEntity = viewer.entities.add({
          polyline: {
            positions: new C.CallbackProperty(() => {
              const t = ((performance.now() / 1000) * (0.18 + speed * 0.025) + seed) % 1.0;
              const headLon = originLon + Math.cos(dirRad) * strokeLen * (t - 0.5);
              const headLat = originLat + Math.sin(dirRad) * strokeLen * (t - 0.5);
              const tailLon = headLon - Math.cos(dirRad) * (strokeLen * 0.6);
              const tailLat = headLat - Math.sin(dirRad) * (strokeLen * 0.6);
              const h = originGroundH + 180;

              return C.Cartesian3.fromDegreesArrayHeights([
                tailLon, tailLat, h,
                headLon, headLat, h,
              ]);
            }, false),
            width: 7.0,
            material: new C.PolylineArrowMaterialProperty(
              new C.CallbackProperty(() => {
                const t = ((performance.now() / 1000) * (0.18 + speed * 0.025) + seed) % 1.0;
                const alpha = Math.sin(t * Math.PI) * 0.9;
                return C.Color.fromCssColorString(colorHex).withAlpha(Math.max(0.15, alpha));
              }, false)
            ),
          },
        });
        windArrowsRef.current.push(arrowEntity);
      }
    }
  };

  // ── Mutually Exclusive Scalar Heatmaps (Rain vs Temp vs Humidity) ─────────
  const buildScalarHeatmap3D = (C: any, viewer: any) => {
    if (scalarHeatmapLayerRef.current) {
      try { viewer.imageryLayers.remove(scalarHeatmapLayerRef.current, true); } catch {}
      scalarHeatmapLayerRef.current = null;
    }

    const center = entryRef.current;
    const radiusDeg = 0.35;
    let canvas: HTMLCanvasElement | null = null;

    if (togglesRef.current.rain) {
      canvas = buildPrecipCanvas(forecastDataRef.current, center, radiusDeg, lw.current.precip);
    } else if (togglesRef.current.temp) {
      canvas = buildTempCanvas(forecastDataRef.current, center, radiusDeg, lw.current.temp);
    } else if (togglesRef.current.humidity) {
      canvas = buildHumidityCanvas(forecastDataRef.current, center, radiusDeg, lw.current.humidity);
    }

    if (!canvas) return;

    const minLon = center.lon - radiusDeg;
    const maxLon = center.lon + radiusDeg;
    const minLat = center.lat - radiusDeg;
    const maxLat = center.lat + radiusDeg;

    const provider = new C.SingleTileImageryProvider({
      url: canvas.toDataURL("image/png"),
      rectangle: C.Rectangle.fromDegrees(minLon, minLat, maxLon, maxLat),
    });

    const layer = viewer.imageryLayers.addImageryProvider(provider);
    layer.alpha = heatmapIntensity;
    scalarHeatmapLayerRef.current = layer;
  };

  // ── Falling Rain Streaks ──────────────────────────────────────────────────
  const buildRainStreaks3D = (C: any, viewer: any) => {
    for (const e of rainStreaksRef.current) {
      try { viewer.entities.remove(e); } catch {}
    }
    rainStreaksRef.current = [];

    if (!togglesRef.current.rain) return;

    const center = entryRef.current;
    const avgPrecip = lw.current.precip ?? 0;
    const count = avgPrecip < 0.5 ? 0 : Math.round(Math.min(220, avgPrecip * 40));

    for (let n = 0; n < count; n++) {
      const angle = n * 2.399;
      const r = Math.sqrt((n + 1) / Math.max(1, count)) * 0.22;
      const streakLon = center.lon + Math.cos(angle) * r;
      const streakLat = center.lat + Math.sin(angle) * r;
      const seed = (n % 31) / 31;
      const fallSpeed = 0.6 + (n % 7) * 0.15;
      const heavy = n % 3 === 0;

      const streakEntity = viewer.entities.add({
        polyline: {
          positions: new C.CallbackProperty(() => {
            const t = ((performance.now() / 1000) * fallSpeed + seed) % 1.0;
            const topH = 2200;
            const yTop = topH * (1 - t);
            const streakLen = heavy ? 140 : 85;
            const yBot = Math.max(10, yTop - streakLen);
            const slantU = (lw.current.u10 ?? 4) * 6e-6 * (1 - t);
            const slantV = (lw.current.v10 ?? 3) * 5e-6 * (1 - t);

            return C.Cartesian3.fromDegreesArrayHeights([
              streakLon + slantU, streakLat + slantV, yTop,
              streakLon + slantU, streakLat + slantV, yBot,
            ]);
          }, false),
          width: heavy ? 2.6 : 1.6,
          material: new C.ColorMaterialProperty(
            new C.CallbackProperty(() => {
              const rate = Math.max(0.6, lw.current.precip ?? 0.6);
              const alpha = heavy ? Math.min(0.9, 0.5 + rate * 0.08) : Math.min(0.7, 0.3 + rate * 0.05);
              return C.Color.fromCssColorString(heavy ? "#ffffff" : "#bae6fd").withAlpha(alpha);
            }, false)
          ),
        },
      });
      rainStreaksRef.current.push(streakEntity);
    }
  };

  // ── 3D Lightning Mockup (Branching bolts with ground/sky flash) ───────────
  const buildLightning3D = (C: any, viewer: any) => {
    for (const e of lightningStreaksRef.current) {
      try { viewer.entities.remove(e); } catch {}
    }
    lightningStreaksRef.current = [];

    const shouldShow =
      userLightningRef.current !== null
        ? userLightningRef.current
        : Boolean(lw.current.lightningPoD >= 40 || lw.current.thunder);
    if (!shouldShow) return;

    const center = entryRef.current;
    const count = 10;

    for (let i = 0; i < count; i++) {
      const r = Math.sqrt(Math.random()) * 0.35;
      const angle = Math.random() * Math.PI * 2;
      const startLon = center.lon + Math.cos(angle) * r;
      const startLat = center.lat + Math.sin(angle) * r;

      const positions: number[] = [];
      let curAlt = 2600 + Math.random() * 2200;
      let curLat = startLat;
      let curLon = startLon;
      positions.push(curLon, curLat, curAlt);

      while (curAlt > 0) {
        curAlt -= (250 + Math.random() * 350);
        if (curAlt < 0) curAlt = 0;
        curLat += (Math.random() - 0.5) * 0.02;
        curLon += (Math.random() - 0.5) * 0.02;
        positions.push(curLon, curLat, curAlt);
      }

      const flashOffset = Math.random() * 8;

      const streakEntity = viewer.entities.add({
        polyline: {
          positions: C.Cartesian3.fromDegreesArrayHeights(positions),
          width: 3.5,
          material: new C.ColorMaterialProperty(
            new C.CallbackProperty(() => {
              const t = (performance.now() / 1000) + flashOffset;
              const cycle = t % 3.5;
              if (cycle < 0.22) {
                const intensity = Math.random() > 0.35 ? 1.0 : 0.4;
                return C.Color.fromCssColorString("#e0f2fe").withAlpha(intensity);
              }
              return C.Color.TRANSPARENT;
            }, false)
          )
        }
      });
      lightningStreaksRef.current.push(streakEntity);
    }
  };

  // ── 3D Rainbow Mockup (Oriented strictly opposite the sun / antisolar) ─────
  const buildRainbow3D = (C: any, viewer: any) => {
    for (const e of rainbowEntitiesRef.current) {
      try { viewer.entities.remove(e); } catch {}
    }
    rainbowEntitiesRef.current = [];

    const shouldShow =
      userRainbowRef.current !== null
        ? userRainbowRef.current
        : Boolean(lw.current.rainbowPoD >= 40);
    if (!shouldShow) return;

    const center = entryRef.current;
    const antisolarAz = lw.current.antisolarAzimuth ?? 270;
    const sunElev = Math.max(0.1, Math.min(42.0, lw.current.sunElevation ?? 15));

    // Rainbow distance & physical geometry
    const R = 2200; // meters from observer
    const maxApexAngleDeg = Math.max(2.0, 42.0 - sunElev);
    const maxApexHeight = R * Math.tan(maxApexAngleDeg * Math.PI / 180);

    const BANDS = [
      { color: "#ef4444", rFrac: 1.00, width: 7.0 }, // Red (outer)
      { color: "#f97316", rFrac: 0.98, width: 6.5 }, // Orange
      { color: "#eab308", rFrac: 0.96, width: 6.5 }, // Yellow
      { color: "#22c55e", rFrac: 0.94, width: 6.5 }, // Green
      { color: "#06b6d4", rFrac: 0.92, width: 6.5 }, // Cyan
      { color: "#3b82f6", rFrac: 0.90, width: 6.5 }, // Blue
      { color: "#8b5cf6", rFrac: 0.88, width: 6.5 }, // Violet (inner)
    ];

    const centerCarto = C.Cartographic.fromDegrees(center.lon, center.lat);
    const groundH = viewer.scene.globe.getHeight(centerCarto) ?? 0;

    for (const band of BANDS) {
      const positions: number[] = [];
      const numSteps = 36;
      const spanDeg = 38.0;

      for (let s = 0; s <= numSteps; s++) {
        const beta = -spanDeg + (s / numSteps) * (spanDeg * 2);
        const azRad = (antisolarAz + beta) * (Math.PI / 180);

        const latDeg = center.lat + (Math.cos(azRad) * R) / 110574;
        const lonDeg = center.lon + (Math.sin(azRad) * R) / (111320 * Math.cos(center.lat * Math.PI / 180));

        const archRatio = Math.cos((beta / spanDeg) * (Math.PI / 2));
        const alt = groundH + maxApexHeight * archRatio * band.rFrac;

        positions.push(lonDeg, latDeg, Math.max(groundH, alt));
      }

      const entity = viewer.entities.add({
        polyline: {
          positions: C.Cartesian3.fromDegreesArrayHeights(positions),
          width: band.width,
          material: new C.ColorMaterialProperty(
            new C.CallbackProperty(() => {
              const shimmer = 0.55 + Math.sin(performance.now() / 800) * 0.12;
              return C.Color.fromCssColorString(band.color).withAlpha(shimmer);
            }, false)
          )
        }
      });
      rainbowEntitiesRef.current.push(entity);
    }
  };

  // ── Imperative Camera Handle ──────────────────────────────────────────────
  useImperativeHandle(ref, () => ({
    setNavigation: () => {},
    nudge: () => {},
    setAltitude: (meters) => {
      cameraState.current.range = Math.max(300, Math.min(10000, meters));
      updateCameraLock();
    },
    setAzimuth: (degrees) => {
      cameraState.current.headingDeg = ((degrees % 360) + 360) % 360;
      updateCameraLock();
    },
    setTilt: (degrees) => {
      cameraState.current.pitchDeg = Math.max(-88, Math.min(-5, degrees));
      updateCameraLock();
    },
    recenter: () => {
      cameraState.current = { headingDeg: 20, pitchDeg: -25, range: 6200 };
      updateCameraLock();
    },
  }));

  // ── Rebuild layers when forecastData or toggles update ────────────────────
  useEffect(() => {
    if (!cesiumReadyRef.current) return;
    const C = cesiumRef.current, v = viewerRef.current;
    if (!C || !v || v.isDestroyed?.()) return;

    buildClouds3D(C, v);
    buildWindArrows3D(C, v);
    buildScalarHeatmap3D(C, v);
    buildRainStreaks3D(C, v);
    buildLightning3D(C, v);
    buildRainbow3D(C, v);

    if (osmRoadsLayerRef.current) {
      osmRoadsLayerRef.current.show = Boolean(layerToggles.roads);
    }
  }, [layerToggles, entry, userRainbow, userLightning, pointWeather]);

  // ── Initialize Main Cesium Viewer ─────────────────────────────────────────
  useEffect(() => {
    let disposed = false, animFrame = 0, handler: any;

    loadCesium().then((C: any) => {
      if (disposed || !containerRef.current || viewerRef.current) return;
      cesiumRef.current = C;

      const viewer = new C.Viewer(containerRef.current, {
        baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
        navigationHelpButton: false, animation: false, timeline: false, fullscreenButton: false,
        infoBox: false, selectionIndicator: false,
        baseLayer: new C.ImageryLayer(new C.WebMapTileServiceImageryProvider({
          url: IMAGERY_URL, layer: "s2cloudless-2020_3857", style: "default",
          format: "image/jpeg", tileMatrixSetID: "GoogleMapsCompatible", maximumLevel: 14,
          credit: "Sentinel-2 cloudless · EOX · ESA",
        })),
        contextOptions: { webgl: { alpha: false, antialias: true } },
      });
      viewerRef.current = viewer;

      viewer.scene.globe.enableLighting = true;
      viewer.scene.globe.dynamicAtmosphereLighting = true;
      viewer.scene.globe.depthTestAgainstTerrain = true;
      viewer.scene.globe.baseColor = C.Color.fromCssColorString("#091415");
      viewer.scene.skyAtmosphere.hueShift = -0.08;
      viewer.scene.skyAtmosphere.saturationShift = -0.25;
      viewer.scene.skyAtmosphere.brightnessShift = -0.18;
      viewer.scene.fog.enabled = true;
      viewer.scene.fog.density = 0.0002;
      viewer.resolutionScale = Math.max(1.0, window.devicePixelRatio || 1);

              // Transparent Roads & Highway Overlay Layer (ArcGIS World Transportation)
        C.ArcGisMapServerImageryProvider.fromUrl(
          "https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer"
        )
          .then((provider: any) => {
            if (viewer.isDestroyed?.()) return;
            const roadsLayer = viewer.imageryLayers.addImageryProvider(provider);
            roadsLayer.alpha = 0.95;
            roadsLayer.show = Boolean(togglesRef.current.roads);
            osmRoadsLayerRef.current = roadsLayer;
          })
          .catch((err: any) => {
            console.error("ArcGIS World Transportation load error:", err);
          });

      // Lock Camera Controller Settings
      const ctrl = viewer.scene.screenSpaceCameraController;
      ctrl.enableTranslate = false;
      ctrl.enableRotate = true;
      ctrl.enableTilt = true;
      ctrl.enableZoom = true;
      ctrl.minimumZoomDistance = 300;
      ctrl.maximumZoomDistance = 10000;
      ctrl.inertiaSpin = 0.82;
      ctrl.inertiaZoom = 0.75;

      // Terrain & OSM Buildings
      C.Ion.defaultAccessToken = import.meta.env["VITE_CESIUM_ION_TOKEN"] || "";
      viewer.scene.globe.depthTestAgainstTerrain = false;
      C.ArcGISTiledElevationTerrainProvider.fromUrl(TERRAIN_URL)
        .then((t: any) => { if (!viewer.isDestroyed?.()) viewer.scene.terrainProvider = t; })
        .catch((e: any) => console.error("ArcGIS Terrain error:", e));
      void addOSMBuildings(viewer, C).catch(() => {});

      // Target Marker Entity
      const s = entryRef.current;
      markerEntityRef.current = viewer.entities.add({
        id: "target-fpv-marker",
        position: C.Cartesian3.fromDegrees(s.lon, s.lat, 10),
        point: {
          pixelSize: 12,
          color: C.Color.fromCssColorString("#ffffff"),
          outlineColor: C.Color.fromCssColorString("#a3a3a3"),
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        ellipse: {
          semiMajorAxis: 350,
          semiMinorAxis: 350,
          material: C.Color.fromCssColorString("#ffffff").withAlpha(0.15),
          heightReference: C.HeightReference.CLAMP_TO_GROUND,
        },
      });

      updateCameraLock();

      handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
      handler.setInputAction((click: any) => {
        const pickedObject = viewer.scene.pick(click.position);
        if (pickedObject && pickedObject.id && pickedObject.id.id === "target-fpv-marker") {
          setTooltipMinimized(false);
          return;
        }

        const ray = viewer.camera.getPickRay(click.position);
        const cart = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined;
        if (!cart) return;
        const pt = C.Cartographic.fromCartesian(cart);
        const newLon = C.Math.toDegrees(pt.longitude);
        const newLat = C.Math.toDegrees(pt.latitude);

        const dist = Math.hypot(newLon - entryRef.current.lon, newLat - entryRef.current.lat);
        if (dist < 0.01) {
          setTooltipMinimized(false);
          return;
        }

        entryRef.current = { lon: newLon, lat: newLat };
        if (markerEntityRef.current) {
          markerEntityRef.current.position = cart;
        }
        setTooltipMinimized(false);

        cbRef.current.onFeature(null);
        cbRef.current.onLocation({ lon: newLon, lat: newLat });
        updateCameraLock();
      }, C.ScreenSpaceEventType.LEFT_CLICK);

      cesiumReadyRef.current = true;

      buildClouds3D(C, viewer);
      buildWindArrows3D(C, viewer);
      buildScalarHeatmap3D(C, viewer);
      buildRainStreaks3D(C, viewer);
      buildLightning3D(C, viewer);
      buildRainbow3D(C, viewer);

      // ── Render Frame Loop ──────────────────────────────────────────────────
      let prev = performance.now();
      const animate = () => {
        if (disposed || viewer.isDestroyed?.()) return;
        const now = performance.now(), dt = Math.min((now - prev) / 1000, 0.05); prev = now;
        lw.current.phase += dt * 2.0;

                  const sPoint = entryRef.current;

          // Sync nearest forecast metrics for tooltip ONLY if pointWeather is not provided
          if (!pointWeatherRef.current?.surface) {
            const fd = forecastDataRef.current;
            if (fd && fd.length > 0) {
              let minD = Infinity,
                best: any = null;
              for (const pt of fd) {
                const d = Math.hypot(pt.lon - sPoint.lon, pt.lat - sPoint.lat);
                if (d < minD) {
                  minD = d;
                  best = pt;
                }
              }
              if (best && minD < 6.0) {
                lw.current.precip = best.precip ?? 0.2;
                lw.current.temp = best.temp ?? best.t2m ?? 18.5;
                lw.current.humidity = Math.round(best.rh ?? 65);
                lw.current.clouds = best.clouds ?? 68;
                lw.current.vis = best.visibility_km ?? 12.4;
                lw.current.u10 = best.u10 ?? 5;
                lw.current.v10 = best.v10 ?? 4;
                lw.current.thunder = best.thunder ?? false;
                lw.current.lightningPoD = best.pod_lightning ?? 15;
                lw.current.rainbowPoD = best.pod_rainbow ?? 35;
                lw.current.antisolarAzimuth = best.antisolar_azimuth ?? 270;
                lw.current.sunElevation = best.sun_elevation ?? 15;

                const speedKmh = Math.round(Math.hypot(lw.current.u10, lw.current.v10) * 3.6);
                const dirDeg = Math.round(
                  ((Math.atan2(-lw.current.u10, -lw.current.v10) * 180) / Math.PI + 360) % 360,
                );

                setTooltipData({
                  rain: Number(lw.current.precip.toFixed(1)),
                  temp: Number(lw.current.temp.toFixed(1)),
                  humidity: lw.current.humidity,
                  clouds: Math.round(lw.current.clouds),
                  vis: Number(lw.current.vis.toFixed(1)),
                  windSpd: speedKmh,
                  windDir: `${dirDeg}°`,
                  lightningPoD: lw.current.lightningPoD,
                  rainbowPoD: lw.current.rainbowPoD,
                  antisolarAzimuth: Math.round(lw.current.antisolarAzimuth),
                  rainbowDirection: `${Math.round(lw.current.antisolarAzimuth)}°`,
                });
              }
            }
          }

          // Project Target Cartesian to Canvas for Floating Tooltip
          const targetCart = C.Cartesian3.fromDegrees(sPoint.lon, sPoint.lat, 20);
          const canvasPos = C.SceneTransforms.worldToWindowCoordinates(viewer.scene, targetCart);
          if (canvasPos) {
            setTooltipPos({ x: canvasPos.x, y: canvasPos.y, show: true });
          } else {
            setTooltipPos((prev) => ({ ...prev, show: false }));
          }

          const curHeading = C.Math.toDegrees(viewer.camera.heading);
          const curPitch = C.Math.toDegrees(viewer.camera.pitch);
          const targetCenter = C.Cartesian3.fromDegrees(sPoint.lon, sPoint.lat, 0);
          const dist = C.Cartesian3.distance(targetCenter, viewer.camera.positionWC);
          cameraState.current.headingDeg = Math.round((curHeading + 360) % 360);
          cameraState.current.pitchDeg = Math.round(curPitch);
          cameraState.current.range = Math.round(dist);

          viewer.scene.fog.density = togglesRef.current.visibility
            ? Math.min(0.0028, 0.00012 + 0.002 / Math.max(0.5, lw.current.vis))
            : 0.00008;

          animFrame = requestAnimationFrame(animate);
        };
        animFrame = requestAnimationFrame(animate);
      })
      .catch((e: unknown) => console.error("Cesium init failed", e));

    return () => {
      disposed = true;
      cesiumReadyRef.current = false;
      cancelAnimationFrame(animFrame);
      handler?.destroy?.();
      const v = viewerRef.current;
      v?.destroy?.();
      viewerRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Hour slider ────────────────────────────────────────────────────────────
  useEffect(() => {
    const v = viewerRef.current,
      C = cesiumRef.current;
    if (!v || !C || v.isDestroyed?.()) return;
    const dateToUse = currentTime ?? new Date(Date.now() + hour * 3_600_000);
    v.clock.shouldAnimate = false;
    v.clock.currentTime = C.JulianDate.fromDate(dateToUse);
    v.scene.light = new C.SunLight();
    v.scene.globe.enableLighting = true;
    v.scene.skyAtmosphere.brightnessShift =
      -0.35 + Math.max(0, Math.sin(((hour - 6) / 24) * Math.PI * 2)) * 0.35;
  }, [hour, currentTime]);

  return (
    <div className="absolute inset-0 select-none">
      <div ref={containerRef} className="absolute inset-0" aria-label="Interactive atmospheric 3D map" />

      {/* Floating Target Marker Tooltip: Location (FPV) with PoD & Mockups */}
      {tooltipPos.show && (() => {
        const placeBelow = tooltipPos.y < 230;
        return (
          <div
            className={`pointer-events-none absolute z-30 -translate-x-1/2 transition-transform duration-75 ${
              placeBelow ? "translate-y-3" : "-translate-y-[105%]"
            }`}
            style={{ left: tooltipPos.x, top: tooltipPos.y }}
          >
            {tooltipMinimized ? (
              <div className="flex flex-col items-center">
                {placeBelow && (
                  <div className="mb-1 h-2 w-2 rotate-45 border-l border-t border-white/20 bg-panel/85 backdrop-blur-2xl" />
                )}
                <button
                  type="button"
                  onClick={() => setTooltipMinimized(false)}
                  className="pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full border border-white/25 bg-panel/80 backdrop-blur-xl shadow-xl hover:bg-panel/95 transition-all hover:scale-110 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)]"
                  aria-label="Restore tooltip"
                >
                  <div className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse" />
                </button>
                {!placeBelow && (
                  <div className="mt-1 h-2 w-2 rotate-45 border-r border-b border-white/25 bg-slate-900/45 backdrop-blur-3xl" />
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center">
                {placeBelow && (
                  <div className="mx-auto -mb-1.5 h-2.5 w-2.5 rotate-45 border-l border-t border-white/25 bg-slate-900/45 backdrop-blur-3xl z-10" />
                )}
                <div className="pointer-events-auto rounded-2xl border border-white/25 bg-slate-900/45 p-2.5 sm:p-3 shadow-2xl backdrop-blur-3xl text-slate-100 min-w-[215px] max-w-[270px] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.25)]">
                  <div className="flex items-center justify-between border-b border-white/10 pb-1.5 mb-2">
                    <div className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                      <span className="font-mono text-[11px] font-semibold tracking-wide text-white/90 uppercase">
                        Focal Pin
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTooltipMinimized(true)}
                      className="text-white/50 hover:text-white p-0.5 rounded-md transition-colors"
                      aria-label="Minimize tooltip"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Comprehensive Weather Variables - Compact 2 Column Grid */}
                  <div className="grid grid-cols-2 gap-x-2.5 gap-y-1 font-mono text-[10.5px]">
                    <div className="flex justify-between items-center text-slate-300">
                      <span>🌡️ Temp</span>
                      <span className="font-bold text-amber-300">{tooltipData.temp}°C</span>
                    </div>
                    <div className="flex justify-between items-center text-slate-300">
                      <span>☁️ Clouds</span>
                      <span className="font-bold text-slate-100">{tooltipData.clouds}%</span>
                    </div>

                    <div className="flex justify-between items-center text-slate-300">
                      <span>💧 Humid</span>
                      <span className="font-bold text-cyan-300">{tooltipData.humidity}%</span>
                    </div>
                    <div className="flex justify-between items-center text-slate-300">
                      <span>👁️ Vis</span>
                      <span className="font-bold text-slate-100">{tooltipData.vis}km</span>
                    </div>

                    <div className="flex justify-between items-center text-slate-300">
                      <span>🌧️ Rain</span>
                      <span className="font-bold text-blue-400">{tooltipData.rain}mm</span>
                    </div>
                    <div className="flex justify-between items-center text-slate-300">
                      <span>💨 Wind</span>
                      <span className="font-bold text-emerald-400">
                        {tooltipData.windSpd}k {tooltipData.windDir}
                      </span>
                    </div>
                  </div>

                  {/* Probability of Detection (PoD) Section */}
                  <div className="mt-2 pt-1.5 border-t border-white/10 grid grid-cols-2 gap-1.5 font-mono text-[10px]">
                    <div className="flex items-center justify-between p-1 rounded-lg bg-white/5 border border-white/10">
                      <span className="text-yellow-300 font-medium flex items-center gap-0.5">⚡ Ltng</span>
                      <span
                        className={`px-1 py-0.2 rounded text-[9.5px] font-bold ${
                          tooltipData.lightningPoD >= 50
                            ? "bg-red-500/30 text-red-300 border border-red-500/40"
                            : tooltipData.lightningPoD >= 25
                            ? "bg-yellow-500/30 text-yellow-300 border border-yellow-500/40"
                            : "bg-white/10 text-white/70"
                        }`}
                      >
                        {tooltipData.lightningPoD}%
                      </span>
                    </div>

                    <div className="flex items-center justify-between p-1 rounded-lg bg-white/5 border border-white/10">
                      <span className="text-pink-300 font-medium flex items-center gap-0.5">🌈 Rainb</span>
                      <span
                        className={`px-1 py-0.2 rounded text-[9.5px] font-bold ${
                          tooltipData.rainbowPoD >= 50
                            ? "bg-emerald-500/30 text-emerald-300 border border-emerald-500/40"
                            : tooltipData.rainbowPoD >= 25
                            ? "bg-cyan-500/30 text-cyan-300 border border-cyan-500/40"
                            : "bg-white/10 text-white/70"
                        }`}
                        title={`Antisolar: ${tooltipData.rainbowDirection}`}
                      >
                        {tooltipData.rainbowPoD}%
                      </span>
                    </div>
                  </div>

                  {/* 3D Mockup Preview Buttons */}
                  <div className="mt-2 pt-1.5 border-t border-white/10 flex gap-1.5">
                  <button
                      type="button"
                      onClick={() => setUserLightning(!isLightningActive)}
                      className={`flex-1 py-1 px-1.5 rounded-lg text-[9.5px] font-bold border transition-colors flex items-center justify-center gap-1 ${
                        isLightningActive
                          ? "bg-yellow-500/30 border-yellow-400 text-yellow-200"
                          : "bg-white/5 border-white/15 text-white/70 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <span>⚡</span>
                      {isLightningActive ? "Hide Bolts" : "3D Bolts"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setUserRainbow(!isRainbowActive)}
                      className={`flex-1 py-1 px-1.5 rounded-lg text-[9.5px] font-bold border transition-colors flex items-center justify-center gap-1 ${
                        isRainbowActive
                          ? "bg-pink-500/30 border-pink-400 text-pink-200"
                          : "bg-white/5 border-white/15 text-white/70 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <Sparkles className="h-3 w-3 text-pink-400" />
                      {isRainbowActive ? "Hide Arc" : "3D Rainbow"}
                    </button>
                  </div>

                  {onOpenSounding && (
                    <div className="mt-1.5 pt-1 border-t border-white/10">
                      <button
                        type="button"
                        onClick={onOpenSounding}
                        className="w-full py-1 px-2 rounded-lg text-[10px] font-bold border border-primary/40 bg-primary/20 text-primary hover:bg-primary/30 transition-colors flex items-center justify-center gap-1.5 shadow-sm"
                      >
                        <Thermometer className="h-3.5 w-3.5" />
                        <span>Vertical Sounding Profile</span>
                      </button>
                    </div>
                  )}
                </div>
                {!placeBelow && (
                  <div className="mx-auto -mt-1.5 h-2.5 w-2.5 rotate-45 border-r border-b border-white/25 bg-slate-900/45 backdrop-blur-3xl z-10" />
                )}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
});

WeatherGlobe.displayName = "WeatherGlobe";
export default WeatherGlobe;
