import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { loadCesium } from "@/lib/cesium-loader";
import { X } from "lucide-react";

export type LayerToggles = {
  clouds: boolean;
  rain: boolean;
  wind: boolean;
  visibility: boolean;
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

const IMAGERY_URL = import.meta.env["VITE_IMAGERY_URL"] || "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/GoogleMapsCompatible/{TileMatrix}/{TileRow}/{TileCol}.jpg";
const TERRAIN_URL = import.meta.env["VITE_TERRAIN_URL"] || "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";
const CENTER = { lon: 7.45, lat: 46.21 };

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
  radiusDeg = 0.35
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

  // No synthetic fallback — if there's no real precip data, canvas stays clear
  if (points.length === 0) return canvas;

  for (const pt of points) {
    const val = pt.val;
    if (val < 0.05) continue;
    const r = Math.max(35, Math.min(120, 40 + val * 12));
    const g = ctx.createRadialGradient(pt.x, pt.y, 2, pt.x, pt.y, r);

    // Rain color ramp matching FPV Weather reference:
    // 0.1 mm/h: Blue -> 1 mm/h: Teal/Green -> 5 mm/h: Yellow -> 10+ mm/h: Red/Magenta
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
  }

  return canvas;
}

// ── Build Photorealistic Sky Cloud Canopy Canvas ──────────────────────────────
function buildCloudCanopyCanvas(cloudCoverPct: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, 1024, 1024);
  // Truly proportional: low cloud cover = very faint / no clouds
  const fraction = Math.max(0, Math.min(1, cloudCoverPct / 100));
  if (fraction < 0.03) return canvas; // < 3% → nothing at all
  const cloudAlpha = fraction * 0.85;

  // Count scales from 0 at 0% to ~100 at 100%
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

async function addOSMBuildings(viewer: any, Cesium: any, center: { lon: number; lat: number }) {
  try {
    Cesium.Ion.defaultAccessToken = import.meta.env["VITE_CESIUM_ION_TOKEN"] || "";
    const b = await Cesium.createOsmBuildingsAsync();
    b.style = new Cesium.Cesium3DTileStyle({
      color: "color('#f8fafc', 0.95)"
    });
    if (!viewer.isDestroyed?.()) viewer.scene.primitives.add(b);
    return;
  } catch (e) {
    console.error("OSM Buildings load error:", e);
  }
}

const WeatherGlobe = forwardRef<WeatherGlobeHandle, Props>(function WeatherGlobe(
  { hour, visibility, entry, layerToggles = { clouds: true, rain: true, wind: true, visibility: true },
    heatmapIntensity = 0.85,
    onFeature, onLocation, onCameraMove,
    forecastData, windLevels, gridLats, gridLons },
  ref,
) {
  const entryRef = useRef(entry ?? CENTER);
  useEffect(() => { entryRef.current = entry ?? CENTER; }, [entry]);

  // Dynamic Heatmap Opacity Update
  useEffect(() => {
    if (rainHeatmapLayerRef.current) {
      rainHeatmapLayerRef.current.alpha = heatmapIntensity;
    }
  }, [heatmapIntensity]);

  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<any>(null);
  const cesiumRef = useRef<any>(null);
  const cesiumReadyRef = useRef(false);

  // Floating tooltip screen coordinates & data state
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number; show: boolean }>({ x: 0, y: 0, show: false });
  const [tooltipMinimized, setTooltipMinimized] = useState(false);
  const [tooltipData, setTooltipData] = useState<{ rain: number; clouds: number; vis: number; windSpd: number; windDir: string }>({
    rain: 0.2, clouds: 68, vis: 12.4, windSpd: 8, windDir: "NE",
  });

  // Live atmospheric variables
  const lw = useRef({
    lon: (entry ?? CENTER).lon, lat: (entry ?? CENTER).lat, alt: 6200,
    azimuth: 20, tilt: -25,
    precip: 0.2, clouds: 68, vis: 12.4, u10: 5, v10: 4, thunder: false,
    phase: 0,
  });

  // Camera lock control state
  const cameraState = useRef({
    headingDeg: 20,
    pitchDeg: -25,
    range: 6200,
  });

  // 3D Primitives & Layers
  const cloudCollectionRef = useRef<any>(null);
  const windArrowsRef = useRef<any[]>([]);
  const rainHeatmapLayerRef = useRef<any>(null);
  const markerEntityRef = useRef<any>(null);

  const forecastDataRef = useRef<any[]|null>(null); forecastDataRef.current = forecastData ?? null;
  const windLevelsRef   = useRef<WindLevelGrid[]>([]); windLevelsRef.current = windLevels ?? [];
  const gridLatsRef     = useRef<number[]>([]); gridLatsRef.current = gridLats ?? [];
  const gridLonsRef     = useRef<number[]>([]); gridLonsRef.current = gridLons ?? [];

  const hourRef = useRef(hour); hourRef.current = hour;
  const visRef  = useRef(visibility); visRef.current = visibility;
  const togglesRef = useRef(layerToggles); togglesRef.current = layerToggles;
  const cbRef   = useRef({ onFeature, onLocation }); cbRef.current = { onFeature, onLocation };
  const onCamRef= useRef(onCameraMove); onCamRef.current = onCameraMove;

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

  // ── Build Photorealistic Atmospheric Cloud Layer ─────────────────────────────
  const cloudCanopyLayerRef = useRef<any>(null);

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

    // 1. Cloud Canopy as an imagery layer (properly supports per-pixel alpha)
    //    Layer alpha is directly proportional to cldfra so low cloud = translucent,
    //    high cloud = more opaque.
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
      // Alpha scales with cloud fraction: 5% cloud → very faint, 100% → 0.7 max
      layer.alpha = Math.min(0.7, fraction * 0.75);
      cloudCanopyLayerRef.current = layer;
    }

    // 2. Volumetric 3D Cloud Collection (Lower Atmosphere 900m - 1,500m)
    const clouds = new C.CloudCollection();
    cloudCollectionRef.current = clouds;

    // Truly proportional: 0% cloud → 0 puffs, 100% → 45 puffs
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

  // ── Rebuild 3D Animated Flowing Wind Vector Arrows ─────────────────────────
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

        let colorHex = "#34d399"; // emerald green
        if (speed > 15) colorHex = "#f43f5e"; // red/pink
        else if (speed > 10) colorHex = "#facc15"; // yellow
        else if (speed > 5) colorHex = "#38bdf8"; // sky blue

        const strokeLen = Math.max(0.025, Math.min(0.06, speed * 0.004));

        const arrowEntity = viewer.entities.add({
          polyline: {
            positions: new C.CallbackProperty(() => {
              const t = ((performance.now() / 1000) * (0.18 + speed * 0.025) + seed) % 1.0;
              // Straight forward movement along wind vector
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

  // ── Rebuild Terrain Precipitation Heatmap & 3D Falling Rainfall ──────────
  const rainStreaksRef = useRef<any[]>([]);

  const buildRainHeatmap3D = (C: any, viewer: any) => {
    // 1. Remove previous imagery layer & rain entities
    if (rainHeatmapLayerRef.current) {
      try { viewer.imageryLayers.remove(rainHeatmapLayerRef.current, true); } catch {}
      rainHeatmapLayerRef.current = null;
    }
    for (const e of rainStreaksRef.current) {
      try { viewer.entities.remove(e); } catch {}
    }
    rainStreaksRef.current = [];

    if (!togglesRef.current.rain) return;

    const center = entryRef.current;
    const radiusDeg = 0.35;
    const canvas = buildPrecipCanvas(forecastDataRef.current, center, radiusDeg);

    const minLon = center.lon - radiusDeg;
    const maxLon = center.lon + radiusDeg;
    const minLat = center.lat - radiusDeg;
    const maxLat = center.lat + radiusDeg;

    // 2. Terrain Radar Heatmap Overlay
    const provider = new C.SingleTileImageryProvider({
      url: canvas.toDataURL("image/png"),
      rectangle: C.Rectangle.fromDegrees(minLon, minLat, maxLon, maxLat),
    });

    const layer = viewer.imageryLayers.addImageryProvider(provider);
    layer.alpha = heatmapIntensity;
    rainHeatmapLayerRef.current = layer;

    // 3. Animated 3D Falling Rain Streaks — scale count by actual precip rate
    // Under 0.5 mm/h → 0 streaks.  At 2 mm/h → ~80.  At 10+ mm/h → 220 (cap).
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

  // ── Rebuild Simulated Lightning Streaks ──────────────────────────────────
  const lightningStreaksRef = useRef<any[]>([]);

  const buildLightning3D = (C: any, viewer: any) => {
    for (const e of lightningStreaksRef.current) {
      try { viewer.entities.remove(e); } catch {}
    }
    lightningStreaksRef.current = [];

    // Lightning requires the precipitation layer to be active
    if (!togglesRef.current.rain) return;

    const center = entryRef.current;
    
    // Create 12 ambient lightning bolts scattered around the storm center
    const count = 12;
    for (let i = 0; i < count; i++) {
      const r = Math.sqrt(Math.random()) * 0.4;
      const angle = Math.random() * Math.PI * 2;
      const startLon = center.lon + Math.cos(angle) * r;
      const startLat = center.lat + Math.sin(angle) * r;
      
      const positions: number[] = [];
      let curAlt = 2800 + Math.random() * 2500;
      let curLat = startLat;
      let curLon = startLon;
      positions.push(curLon, curLat, curAlt);
      
      // Generate jagged path down to ground
      while (curAlt > 0) {
        curAlt -= (300 + Math.random() * 400);
        if (curAlt < 0) curAlt = 0;
        curLat += (Math.random() - 0.5) * 0.025;
        curLon += (Math.random() - 0.5) * 0.025;
        positions.push(curLon, curLat, curAlt);
      }

      const flashOffset = Math.random() * 10;
      
      const streakEntity = viewer.entities.add({
        polyline: {
          positions: C.Cartesian3.fromDegreesArrayHeights(positions),
          width: 3.5,
          material: new C.ColorMaterialProperty(
            new C.CallbackProperty(() => {
              // Hide lightning if current forecast point doesn't indicate thunderstorms
              if (!lw.current.thunder) return C.Color.TRANSPARENT;
              
              const t = (performance.now() / 1000) + flashOffset;
              const cycle = t % 4.0; // Strike opportunity every 4 seconds
              
              // Only visible for 0.2s window
              if (cycle < 0.2) {
                // Flickering effect within that 0.2s window
                const intensity = Math.random() > 0.4 ? 1.0 : 0.3;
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
    buildRainHeatmap3D(C, v);
    buildLightning3D(C, v);
  }, [layerToggles, entry]);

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
      viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.5);

      // Lock Camera Controller Settings (Disable Translate so target stays pinned)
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
      void addOSMBuildings(viewer, C, entryRef.current).catch(() => {});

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

      // Fly to initial target lock
      updateCameraLock();

      // Screen space event handler: Left click sets new focal point
      handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
      handler.setInputAction((click: any) => {
        // If clicking the marker itself, just restore tooltip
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

        // Prevent micro-movements (less than ~1km) from triggering expensive rebuilds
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
      buildRainHeatmap3D(C, viewer);

      // ── Render Frame Loop ──────────────────────────────────────────────────
      let prev = performance.now();
      const animate = () => {
        if (disposed || viewer.isDestroyed?.()) return;
        const now = performance.now(), dt = Math.min((now - prev) / 1000, 0.05); prev = now;
        lw.current.phase += dt * 2.0;

        // Sync nearest forecast metrics for tooltip
        const fd = forecastDataRef.current;
        const sPoint = entryRef.current;
        if (fd && fd.length > 0) {
          let minD = Infinity, best: any = null;
          for (const pt of fd) {
            const d = Math.hypot(pt.lon - sPoint.lon, pt.lat - sPoint.lat);
            if (d < minD) { minD = d; best = pt; }
          }
          if (best && minD < 6.0) {
            lw.current.precip = best.precip ?? 0.2;
            lw.current.clouds = best.clouds ?? 68;
            lw.current.vis = best.visibility_km ?? 12.4;
            lw.current.u10 = best.u10 ?? 5;
            lw.current.v10 = best.v10 ?? 4;

            const speedMs = Math.hypot(lw.current.u10, lw.current.v10);
            const dirDeg = Math.round((Math.atan2(-lw.current.u10, -lw.current.v10) * 180 / Math.PI + 360) % 360);

            setTooltipData({
              rain: Number(lw.current.precip.toFixed(1)),
              clouds: Math.round(lw.current.clouds),
              vis: Number(lw.current.vis.toFixed(1)),
              windSpd: Math.round(speedMs),
              windDir: `${dirDeg}°`,
            });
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

        // Sync camera pitch/heading with controls state during user orbit drag
        const curHeading = C.Math.toDegrees(viewer.camera.heading);
        const curPitch = C.Math.toDegrees(viewer.camera.pitch);
        const curCart = C.Cartographic.fromCartesian(viewer.camera.positionWC);
        const targetCenter = C.Cartesian3.fromDegrees(sPoint.lon, sPoint.lat, 0);
        const dist = C.Cartesian3.distance(targetCenter, viewer.camera.positionWC);
        cameraState.current.headingDeg = Math.round((curHeading + 360) % 360);
        cameraState.current.pitchDeg = Math.round(curPitch);
        cameraState.current.range = Math.round(dist);

        // Fog
        viewer.scene.fog.density = togglesRef.current.visibility
          ? Math.min(0.0028, 0.00012 + 0.002 / Math.max(0.5, lw.current.vis))
          : 0.00008;

        animFrame = requestAnimationFrame(animate);
      };
      animFrame = requestAnimationFrame(animate);
    }).catch((e: unknown) => console.error("Cesium init failed", e));

    return () => {
      disposed = true; cesiumReadyRef.current = false;
      cancelAnimationFrame(animFrame); handler?.destroy?.();
      const v = viewerRef.current;
      v?.destroy?.();
      viewerRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Hour slider ────────────────────────────────────────────────────────────
  useEffect(() => {
    const v = viewerRef.current, C = cesiumRef.current; if (!v || !C || v.isDestroyed?.()) return;
    const base = new Date(); base.setMinutes(0, 0, 0);
    v.clock.shouldAnimate = false;
    v.clock.currentTime = C.JulianDate.fromDate(new Date(base.getTime() + hour * 3_600_000));
    v.scene.light = new C.SunLight(); v.scene.globe.enableLighting = true;
    v.scene.skyAtmosphere.brightnessShift = -0.35 + Math.max(0, Math.sin(((hour - 6) / 24) * Math.PI * 2)) * 0.35;
  }, [hour]);

  return (
    <div className="absolute inset-0 select-none">
      <div ref={containerRef} className="absolute inset-0" aria-label="Interactive atmospheric map" />

      {/* Floating Target Marker Tooltip: Location (FPV) */}
      {tooltipPos.show && (
        <div
          className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-[120%] transition-transform duration-75"
          style={{ left: tooltipPos.x, top: tooltipPos.y }}
        >
          {tooltipMinimized ? (
            <div className="flex flex-col items-center">
              <button
                type="button"
                onClick={() => setTooltipMinimized(false)}
                className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/60 backdrop-blur-xl shadow-xl hover:bg-black/80 transition-all hover:scale-110"
                aria-label="Restore tooltip"
              >
                <div className="h-2.5 w-2.5 rounded-full bg-white animate-pulse" />
              </button>
              <div className="mt-1 h-2 w-2 rotate-45 border-r border-b border-white/20 bg-black/60" />
            </div>
          ) : (
            <div className="pointer-events-auto rounded-xl border border-white/15 bg-black/60 p-3 shadow-2xl backdrop-blur-xl text-slate-100 min-w-[165px]">
              <div className="flex items-center justify-between border-b border-white/10 pb-1.5 mb-2">
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
                  <span className="font-mono text-xs font-semibold tracking-wide text-white/80 uppercase">Focal Location</span>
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
              <div className="space-y-1 font-mono text-[11px]">
              <div className="flex justify-between gap-3 text-slate-300">
                <span>🌧️ Rain:</span>
                <span className="font-bold text-white">{tooltipData.rain} mm/h</span>
              </div>
              <div className="flex justify-between gap-3 text-slate-300">
                <span>☁️ Cloud Cover:</span>
                <span className="font-bold text-slate-100">{tooltipData.clouds}%</span>
              </div>
              <div className="flex justify-between gap-3 text-slate-300">
                <span>👁️ Visibility:</span>
                <span className="font-bold text-slate-100">{tooltipData.vis} km</span>
              </div>
              <div className="flex justify-between gap-3 text-slate-300">
                <span>💨 Wind:</span>
                <span className="font-bold text-emerald-400">{tooltipData.windSpd} m/s {tooltipData.windDir}</span>
              </div>
              </div>
            </div>
          )}
          
          {/* Tooltip pointer arrow for full view */}
          {!tooltipMinimized && (
            <div className="mx-auto -mt-1 h-2 w-2 rotate-45 border-r border-b border-white/15 bg-black/60" />
          )}
        </div>
      )}
    </div>
  );
});

WeatherGlobe.displayName = "WeatherGlobe";
export default WeatherGlobe;
