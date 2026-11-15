import type { GridPoint } from "@/lib/api-types";
import type {
  GlobeLayer,
  LayerContext,
  CesiumViewer,
  CesiumEntity,
} from "@/components/globe/types";

// ── Build Precipitation Heatmap Canvas ──────────────────────────────────────────
function buildPrecipCanvas(
  forecastData: GridPoint[] | null,
  center: { lon: number; lat: number },
  radiusDeg = 0.35,
  fallbackVal?: number,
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

  const points: Array<{ x: number; y: number; val: number }> = [];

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
  forecastData: GridPoint[] | null,
  center: { lon: number; lat: number },
  radiusDeg = 0.35,
  fallbackVal?: number,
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

  const points: Array<{ x: number; y: number; val: number }> = [];

  if (forecastData && forecastData.length > 0) {
    for (const pt of forecastData) {
      const val: number | undefined = pt.t2m;
      if (
        pt.lon >= minLon &&
        pt.lon <= maxLon &&
        pt.lat >= minLat &&
        pt.lat <= maxLat &&
        val !== undefined
      ) {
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
    g.addColorStop(0.5, col.replace(/[\d.]+\)$/, "0.38)"));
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
    ctx.strokeStyle =
      t >= 30
        ? "rgba(239, 68, 68, 0.8)"
        : t >= 22
          ? "rgba(234, 179, 8, 0.8)"
          : "rgba(56, 189, 248, 0.8)";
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
  forecastData: GridPoint[] | null,
  center: { lon: number; lat: number },
  radiusDeg = 0.35,
  fallbackVal?: number,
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

  const points: Array<{ x: number; y: number; val: number }> = [];

  if (forecastData && forecastData.length > 0) {
    for (const pt of forecastData) {
      const val: number | undefined = pt.rh;
      if (
        pt.lon >= minLon &&
        pt.lon <= maxLon &&
        pt.lat >= minLat &&
        pt.lat <= maxLat &&
        val !== undefined
      ) {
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
    g.addColorStop(0.5, col.replace(/[\d.]+\)$/, "0.35)"));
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

const RADIUS_DEG = 0.35;

/** One scalar heatmap at a time: rain, temperature or humidity, drawn to a canvas imagery layer. */
export function createHeatmapLayer(): GlobeLayer & { setAlpha(alpha: number): void } {
  let layer: CesiumEntity = null;

  const remove = (viewer: CesiumViewer) => {
    if (!layer) return;
    try {
      viewer.imageryLayers.remove(layer, true);
    } catch {
      /* viewer already torn down */
    }
    layer = null;
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer, center, toggles, forecast, live } = ctx;
    remove(viewer);
    let canvas: HTMLCanvasElement | null = null;
    if (toggles.rain) canvas = buildPrecipCanvas(forecast.data, center, RADIUS_DEG, live.precip);
    else if (toggles.temp) canvas = buildTempCanvas(forecast.data, center, RADIUS_DEG, live.temp);
    else if (toggles.humidity)
      canvas = buildHumidityCanvas(forecast.data, center, RADIUS_DEG, live.humidity);
    if (!canvas) return;

    const provider = new C.SingleTileImageryProvider({
      url: canvas.toDataURL("image/png"),
      rectangle: C.Rectangle.fromDegrees(
        center.lon - RADIUS_DEG,
        center.lat - RADIUS_DEG,
        center.lon + RADIUS_DEG,
        center.lat + RADIUS_DEG,
      ),
    });
    layer = viewer.imageryLayers.addImageryProvider(provider);
    layer.alpha = ctx.heatmapIntensity;
  };

  return {
    build,
    update: build,
    dispose: remove,
    setAlpha(alpha) {
      if (layer) layer.alpha = alpha;
    },
  };
}
