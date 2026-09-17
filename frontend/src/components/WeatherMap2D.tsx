import { useEffect, useRef, useState } from "react";
import { Thermometer, Cloud, Droplets, CloudRain, Wind } from "lucide-react";

export type LatLon = { lat: number; lon: number };
export type WeatherLayer = "temperature" | "clouds" | "humidity" | "precipitation" | "wind";

type Props = {
  center: LatLon;
  hour: number;
  forecastData?: any[] | null;
  selectedProfile?: LatLon | null;
  windLevel?: number;
  onWindLevelChange?: (level: number) => void;
  onDropPoint: (point: LatLon) => void;
  onMapClick: (point: LatLon) => void;
  registerResolver: (resolve: ((x: number, y: number) => LatLon) | null) => void;
  onBoundsChange?: (bounds: { min_lat: number; max_lat: number; min_lon: number; max_lon: number } | null, zoom: number) => void;
};

const OSM_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";

const FIELD_POINTS: Record<WeatherLayer, Array<{ lat: number; lon: number; value: number }>> = {
  temperature: [],
  clouds: [],
  humidity: [],
  precipitation: [],
  wind: [],
};

const FIELD_STYLE: Record<WeatherLayer, { label: string; icon: React.ReactNode; low: string; high: string; range: string }> = {
  temperature: { label: "Temperature", icon: <Thermometer className="h-4 w-4" />, low: "rgba(59, 130, 246, 0.05)", high: "rgba(239, 68, 68, 0.78)", range: "-10 — 40°C" },
  clouds: { label: "Cloud Cover", icon: <Cloud className="h-4 w-4" />, low: "rgba(148, 163, 184, 0.05)", high: "rgba(241, 245, 249, 0.85)", range: "0 — 100% Clouds" },
  humidity: { label: "Humidity", icon: <Droplets className="h-4 w-4" />, low: "rgba(6, 182, 212, 0.04)", high: "rgba(37, 99, 235, 0.76)", range: "30 — 100%" },
  precipitation: { label: "Precipitation", icon: <CloudRain className="h-4 w-4" />, low: "rgba(56, 189, 248, 0.04)", high: "rgba(168, 85, 247, 0.82)", range: "0.1 — 10+ mm/h" },
  wind: { label: "Wind Flow", icon: <Wind className="h-4 w-4" />, low: "rgba(100, 100, 120, 0.04)", high: "rgba(220, 220, 240, 0.6)", range: "0 — 120 km/h" },
};

function drawField(canvas: HTMLCanvasElement, map: any, layer: WeatherLayer, hour: number, forecastData?: any[] | null) {
  const size = map.getSize();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(size.x * scale);
  canvas.height = Math.round(size.y * scale);
  canvas.style.width = `${size.x}px`;
  canvas.style.height = `${size.y}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);
  ctx.clearRect(0, 0, size.x, size.y);

  // Suppress scalar heatmap blobs when viewing wind streamlines
  if (layer === "wind") return;

  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "blur(20px)";

  const style = FIELD_STYLE[layer] || FIELD_STYLE.temperature;
  if (!style) return;
  
  let points: Array<{ lat: number; lon: number; value: number; raw: number }> = [];
  if (forecastData && forecastData.length > 0) {
     points = forecastData.map(pt => {
        let rawVal = 0;
        if (pt.hourly) {
            const valArray = layer === "temperature" ? pt.hourly.temperature_2m :
                             layer === "humidity" ? pt.hourly.relative_humidity_2m :
                             layer === "precipitation" ? pt.hourly.precipitation :
                             layer === "clouds" ? (pt.hourly.cloudcover ?? 0) :
                             pt.hourly.windspeed_10m;
            if (valArray && valArray.length > hour) {
                rawVal = valArray[hour];
            }
        } else {
            if (layer === "temperature") {
                rawVal = pt.t2m ?? 0;
            } else if (layer === "humidity") {
                rawVal = pt.rh ?? 50;
            } else if (layer === "precipitation") {
                rawVal = pt.precip ?? 0;
            } else if (layer === "clouds") {
                rawVal = pt.clouds ?? 0;
            } else if (layer === "wind") {
                rawVal = Math.sqrt((pt.u10 || 0) ** 2 + (pt.v10 || 0) ** 2) * 3.6;
            }
        }
        
        // Zero-value masking for realistic heatmaps:
        if (layer === "precipitation" && rawVal <= 0.05) return null; // No rain blob if no rain
        if (layer === "clouds" && rawVal < 5) return null; // Clear sky
        if (layer === "humidity" && rawVal < 30) return null; // Dry air

        // Normalize value between 0 and 1 for canvas render
        let normVal = 0;
        if (layer === "temperature") {
            normVal = Math.max(0, Math.min(1, (rawVal + 10) / 45)); // -10 to 35 °C scale
        } else if (layer === "humidity") {
            normVal = Math.max(0, Math.min(1, (rawVal - 30) / 70));
        } else if (layer === "precipitation") {
            normVal = Math.max(0, Math.min(1, rawVal / 8.0)); // 0 to 8 mm/h rain scale
        } else if (layer === "clouds") {
            normVal = Math.max(0, Math.min(1, rawVal / 100.0)); // 0 to 100 % clouds scale
        }
        
        return { lat: pt.lat ?? pt.latitude, lon: pt.lon ?? pt.longitude, value: normVal, raw: rawVal };
     }).filter((pt): pt is { lat: number; lon: number; value: number; raw: number } => pt !== null && pt.lat !== undefined && pt.lon !== undefined);
  }

  points.forEach((cell, index) => {
    let normLon = cell.lon > 180 ? cell.lon - 360 : cell.lon;
    const lonsToDraw = [normLon, normLon - 360, normLon + 360];

    lonsToDraw.forEach((l) => {
      const point = map.latLngToContainerPoint([cell.lat, l]);
      if (point.x < -200 || point.x > size.x + 200 || point.y < -200 || point.y > size.y + 200) return;

      const pulse = 0.90 + Math.sin(hour * 0.28 + index * 1.7) * 0.10;
      const radius = Math.max(100, Math.min(size.x, size.y) * (0.32 + cell.value * 0.18));
      const gradient = ctx.createRadialGradient(point.x, point.y, 4, point.x, point.y, radius);
      
      let highColor = style.high;
      if (layer === "temperature") {
        if (cell.raw < 5) {
          highColor = "rgba(59, 130, 246, 0.72)"; // Cold Blue
        } else if (cell.raw < 18) {
          highColor = "rgba(20, 184, 166, 0.72)"; // Cool Teal/Green
        } else if (cell.raw < 28) {
          highColor = "rgba(245, 158, 11, 0.76)"; // Warm Amber
        } else {
          highColor = "rgba(239, 68, 68, 0.82)"; // Flame Red
        }
      } else if (layer === "precipitation") {
        if (cell.raw > 5.0) {
          highColor = "rgba(168, 85, 247, 0.85)"; // Heavy rain (Violet)
        } else if (cell.raw > 1.5) {
          highColor = "rgba(37, 99, 235, 0.78)"; // Moderate rain (Blue)
        } else {
          highColor = "rgba(56, 189, 248, 0.70)"; // Light rain (Sky cyan)
        }
      }

      const opacity = Math.max(0.18, cell.value * pulse);
      gradient.addColorStop(0, highColor.replace(/0\.\d+\)$/, `${Math.min(0.85, opacity * 0.80)})`));
      gradient.addColorStop(0.5, highColor.replace(/0\.\d+\)$/, `${opacity * 0.40})`));
      gradient.addColorStop(1, style.low);
      ctx.fillStyle = gradient;
      ctx.fillRect(point.x - radius, point.y - radius, radius * 2, radius * 2);
    });
  });
}

// Wind grid cache for vector streamlines
let gridLats: number[] = [];
let gridLons: number[] = [];
let gridData: { u: number; v: number; speed: number }[][] = [];

function updateWindGrid(data: any[] | null | undefined) {
  if (!data || data.length === 0) {
    gridLats = [];
    gridLons = [];
    gridData = [];
    return;
  }
  const latSet = new Set<number>();
  const lonSet = new Set<number>();
  data.forEach((pt) => {
    if (pt.lat !== undefined) latSet.add(pt.lat);
    let l = pt.lon;
    if (l !== undefined) {
      if (l < 0) l += 360;
      lonSet.add(l);
    }
  });
  gridLats = Array.from(latSet).sort((a, b) => b - a); // descending
  gridLons = Array.from(lonSet).sort((a, b) => a - b); // ascending

  const latMap = new Map(gridLats.map((l, i) => [l, i]));
  const lonMap = new Map(gridLons.map((l, i) => [l, i]));

  gridData = Array.from({ length: gridLats.length }, () =>
    Array.from({ length: gridLons.length }, () => ({ u: 0, v: 0, speed: 0 }))
  );

  data.forEach((pt) => {
    let l = pt.lon;
    if (l < 0) l += 360;
    const i = latMap.get(pt.lat);
    const j = lonMap.get(l);
    if (i !== undefined && j !== undefined) {
      const u = pt.u10 ?? 0;
      const v = pt.v10 ?? 0;
      gridData[i][j] = { u, v, speed: Math.sqrt(u * u + v * v) };
    }
  });
}

function getWindVectorAt(lat: number, lon: number) {
  if (gridLats.length < 2 || gridLons.length < 2) {
    return { u: 4.0, v: 0.0, speed: 4.0 };
  }
  let normLon = lon;
  while (normLon < 0) normLon += 360;
  while (normLon >= 360) normLon -= 360;

  const maxLat = gridLats[0];
  const minLat = gridLats[gridLats.length - 1];
  const maxLon = gridLons[gridLons.length - 1];
  const minLon = gridLons[0];

  if (lat > maxLat || lat < minLat || normLon > maxLon || normLon < minLon) {
    return { u: 0, v: 0, speed: 0 };
  }

  const clampedLat = lat;
  const clampedLon = normLon;

  let i = 0;
  while (i < gridLats.length - 2 && gridLats[i + 1] > clampedLat) i++;

  let j = 0;
  while (j < gridLons.length - 2 && gridLons[j + 1] < clampedLon) j++;

  const lat0 = gridLats[i];
  const lat1 = gridLats[i + 1];
  const lon0 = gridLons[j];
  const lon1 = gridLons[j + 1];

  const fy = lat0 !== lat1 ? (lat0 - clampedLat) / (lat0 - lat1) : 0;
  const fx = lon0 !== lon1 ? (clampedLon - lon0) / (lon1 - lon0) : 0;

  const v00 = gridData[i]?.[j] ?? { u: 0, v: 0 };
  const v10 = gridData[i + 1]?.[j] ?? { u: 0, v: 0 };
  const v01 = gridData[i]?.[j + 1] ?? { u: 0, v: 0 };
  const v11 = gridData[i + 1]?.[j + 1] ?? { u: 0, v: 0 };

  const u = (1 - fx) * (1 - fy) * v00.u + fx * (1 - fy) * v01.u + (1 - fx) * fy * v10.u + fx * fy * v11.u;
  const v = (1 - fx) * (1 - fy) * v00.v + fx * (1 - fy) * v01.v + (1 - fx) * fy * v10.v + fx * fy * v11.v;

  const speed = Math.sqrt(u * u + v * v);
  return { u, v, speed };
}

interface StreamlineParticle {
  x: number;
  y: number;
  age: number;
  maxAge: number;
  width: number;
}

export default function WeatherMap2D({ center, hour, forecastData, selectedProfile, windLevel = 0, onWindLevelChange, onDropPoint, onMapClick, registerResolver, onBoundsChange }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fieldCanvasRef = useRef<HTMLCanvasElement>(null);
  const windCanvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const drawRef = useRef<(() => void) | null>(null);
  const clickRef = useRef(onMapClick);
  const hourRef = useRef(hour);
  const layerRef = useRef<WeatherLayer>("temperature");
  const forecastDataRef = useRef(forecastData);
  const onBoundsChangeRef = useRef(onBoundsChange);
  const [layer, setLayer] = useState<WeatherLayer>("temperature");
  clickRef.current = onMapClick;
  hourRef.current = hour;
  layerRef.current = layer;
  forecastDataRef.current = forecastData;
  onBoundsChangeRef.current = onBoundsChange;

  useEffect(() => {
    let disposed = false;
    let animationFrame = 0;
    let map: any;

    import("leaflet").then((mod) => {
      const L: any = (mod as any).default ?? mod;
      if (disposed || !containerRef.current || mapRef.current) return;
      map = L.map(containerRef.current, {
        center: [center.lat, center.lon],
        zoom: 3,
        zoomControl: false,
        attributionControl: true,
        preferCanvas: true,
      });
      mapRef.current = map;
      L.tileLayer(OSM_URL, {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);

      const resizeCanvases = () => {
        if (fieldCanvasRef.current) drawField(fieldCanvasRef.current, map, layerRef.current, hourRef.current, forecastDataRef.current);
        const wind = windCanvasRef.current;
        if (!wind) return;
        const size = map.getSize();
        const scale = window.devicePixelRatio || 1;
        wind.width = Math.round(size.x * scale);
        wind.height = Math.round(size.y * scale);
        wind.style.width = `${size.x}px`;
        wind.style.height = `${size.y}px`;
      };
      drawRef.current = resizeCanvases;
      resizeCanvases();
      map.on("move zoom resize", resizeCanvases);
      map.on("click", (event: any) => clickRef.current({ lat: event.latlng.lat, lon: event.latlng.lng }));
      
      let isAnimatingMap = false;
      map.on("movestart zoomstart", () => {
        isAnimatingMap = true;
      });
      
      // Debounced bounds update — waits 5s of map inactivity before
      // firing onBoundsChange so we don't spam the API during zoom/pan.
      let boundsTimer: ReturnType<typeof setTimeout> | null = null;

      const updateBounds = () => {
        isAnimatingMap = false;
        const size = map.getSize();
        const scale = window.devicePixelRatio || 1;
        // Re-seed particles to prevent streaks after zooming/panning
        particles.forEach(p => resetParticle(p, size.x * scale, size.y * scale));

        // Clear any pending debounce
        if (boundsTimer) clearTimeout(boundsTimer);

        // Wait 5 seconds of no further map interaction before fetching new data
        boundsTimer = setTimeout(() => {
          if (onBoundsChangeRef.current) {
            const bounds = map.getBounds();
            onBoundsChangeRef.current({
              min_lat: bounds.getSouth(),
              max_lat: bounds.getNorth(),
              min_lon: bounds.getWest(),
              max_lon: bounds.getEast(),
            }, map.getZoom());
          }
        }, 5000);
      };
      
      map.on("moveend zoomend resize", updateBounds);
      // Initial load fires immediately (no debounce for first load)
      setTimeout(() => {
        if (onBoundsChangeRef.current) {
          const bounds = map.getBounds();
          onBoundsChangeRef.current({
            min_lat: bounds.getSouth(),
            max_lat: bounds.getNorth(),
            min_lon: bounds.getWest(),
            max_lon: bounds.getEast(),
          }, map.getZoom());
        }
      }, 500);

      registerResolver((x: number, y: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const localX = rect ? x - rect.left : x;
        const localY = rect ? y - rect.top : y;
        const point = map.containerPointToLatLng([localX, localY]);
        return { lat: point.lat, lon: point.lng };
      });

      // Streamline particle pool (4500 max particles)
      const NUM_PARTICLES = 4500;
      const particles: StreamlineParticle[] = [];
      const resetParticle = (p: StreamlineParticle, w: number, h: number) => {
        p.x = Math.random() * w;
        p.y = Math.random() * h;
        p.age = 0;
        p.maxAge = 40 + Math.floor(Math.random() * 70);
        p.width = 0.8 + Math.random() * 0.9;
      };

      for (let i = 0; i < NUM_PARTICLES; i++) {
        const p: StreamlineParticle = { x: 0, y: 0, age: 0, maxAge: 90, width: 1.0 };
        resetParticle(p, 1920, 1080);
        p.age = Math.floor(Math.random() * p.maxAge);
        particles.push(p);
      }

      const animateWind = () => {
        if (disposed) return;
        const canvas = windCanvasRef.current;
        const currentMap = mapRef.current;
        if (canvas && currentMap) {
          const scale = window.devicePixelRatio || 1;
          const width = canvas.width / scale;
          const height = canvas.height / scale;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.setTransform(scale, 0, 0, scale, 0, 0);

            const activeLayer = layerRef.current;
            if (activeLayer !== "wind" && activeLayer !== "currents" || isAnimatingMap) {
              ctx.clearRect(0, 0, width, height);
              animationFrame = requestAnimationFrame(animateWind);
              return;
            }

            // Silky motion trail fade out
            ctx.globalCompositeOperation = "destination-in";
            ctx.fillStyle = "rgba(0, 0, 0, 0.95)";
            ctx.fillRect(0, 0, width, height);
            ctx.globalCompositeOperation = "source-over";

            ctx.lineCap = "round";

            const zoom = currentMap.getZoom();
            const zoomFactor = Math.pow(1.16, zoom - 3);

            // Scale active particle count with zoom level:
            // Zoom 3: 1,200 particles | Zoom 4: 1,800 | Zoom 5: 2,600 | Zoom 6: 3,500 | Zoom 7+: 4,500
            const activeCount = Math.min(particles.length, Math.floor(1000 * Math.pow(1.3, zoom - 3)));

            particles.slice(0, activeCount).forEach((p) => {
              if (p.age >= p.maxAge || p.x < 0 || p.x > width || p.y < 0 || p.y > height) {
                resetParticle(p, width, height);
              }

              const latLng = currentMap.containerPointToLatLng([p.x, p.y]);
              const vector = getWindVectorAt(latLng.lat, latLng.lng);

              // Smooth displacement calculation with velocity capping for jet streams
              const stepScale = 0.38 * zoomFactor;
              
              // Cap visual speed to 22 m/s to prevent huge straight-line streaks 
              // at high altitudes (where real winds can exceed 100 m/s)
              const maxVisualSpeed = 22.0; 
              let renderU = vector.u;
              let renderV = vector.v;
              if (vector.speed > maxVisualSpeed) {
                  const scale = maxVisualSpeed / vector.speed;
                  renderU *= scale;
                  renderV *= scale;
              }

              const dx = renderU * stepScale;
              const dy = -renderV * stepScale;

              const nextX = p.x + dx;
              const nextY = p.y + dy;

              const lifeRatio = p.age / p.maxAge;
              const alpha = Math.sin(lifeRatio * Math.PI) * 0.85;

              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
              ctx.lineTo(nextX, nextY);

              if (layerRef.current === "currents") {
                if (vector.speed > 0.8) {
                  ctx.strokeStyle = `rgba(168, 85, 247, ${alpha})`; // Fast jet currents (Purple/violet)
                } else if (vector.speed > 0.3) {
                  ctx.strokeStyle = `rgba(59, 130, 246, ${alpha})`;  // Mid currents (Ocean Blue)
                } else {
                  ctx.strokeStyle = `rgba(6, 182, 212, ${alpha * 0.75})`; // Slow drift (Cyan)
                }
              } else if (vector.speed > 25) {
                ctx.strokeStyle = `rgba(255, 90, 140, ${alpha})`;
              } else if (vector.speed > 12) {
                ctx.strokeStyle = `rgba(255, 210, 80, ${alpha})`;
              } else if (vector.speed > 5) {
                ctx.strokeStyle = `rgba(100, 235, 255, ${alpha})`;
              } else {
                ctx.strokeStyle = `rgba(210, 245, 255, ${alpha * 0.6})`;
              }

              ctx.lineWidth = p.width;
              ctx.stroke();

              p.x = nextX;
              p.y = nextY;
              p.age++;
            });
          }
        }
        animationFrame = requestAnimationFrame(animateWind);
      };
      animationFrame = requestAnimationFrame(animateWind);
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      registerResolver(null);
      drawRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    updateWindGrid(forecastData, layer);
    drawRef.current?.();
  }, [hour, layer, forecastData]);

  useEffect(() => {
    import("leaflet").then((mod) => {
      const L: any = (mod as any).default ?? mod;
      const map = mapRef.current;
      if (!map) return;
      
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      
      if (selectedProfile) {
        const pinIcon = L.divIcon({
          html: `<div style="font-size: 24px; text-shadow: 0 2px 4px rgba(0,0,0,0.5); transform: translate(-12px, -24px);">📍</div>`,
          className: 'custom-pin-icon',
          iconSize: [0, 0],
          iconAnchor: [0, 0]
        });
        markerRef.current = L.marker([selectedProfile.lat, selectedProfile.lon], { icon: pinIcon }).addTo(map);
      }
    });
  }, [selectedProfile]);

  const active = FIELD_STYLE[layer];

  const windLevels = [
    { level: 0, label: "Surface (10m)" },
    { level: 850, label: "850 hPa (~1.5 km)" },
    { level: 500, label: "500 hPa (~5.5 km)" },
    { level: 300, label: "300 hPa Jet (~9 km)" },
    { level: 200, label: "200 hPa Jet (~12 km)" },
    { level: 10, label: "10 hPa Strat (~30 km)" },
  ];

  const [isLayerMenuOpen, setIsLayerMenuOpen] = useState(false);
  const [isWindMenuOpen, setIsWindMenuOpen] = useState(false);

  return (
    <div className="absolute inset-0 z-0 isolate">
      <div ref={containerRef} className="h-full w-full" />
      <canvas ref={fieldCanvasRef} className="pointer-events-none absolute inset-0 z-[400] mix-blend-multiply" />
      <canvas ref={windCanvasRef} className="pointer-events-none absolute inset-0 z-[410]" aria-label="Predominant wind flow" />

      {/* Main Layer Toolbar with Icon + Text Labels */}
      <div 
        className="glass-tooltip absolute left-3 top-[4.5rem] z-[500] sm:left-6 sm:top-24 p-2 flex flex-col gap-1.5 rounded-2xl border border-border/60 backdrop-blur-2xl shadow-2xl select-none transition-all duration-300 bg-panel/95"
        onPointerDown={(event) => event.stopPropagation()}
        onMouseEnter={() => setIsLayerMenuOpen(true)}
        onMouseLeave={() => setIsLayerMenuOpen(false)}
      >
        <button 
           onClick={() => setIsLayerMenuOpen(!isLayerMenuOpen)}
           className="text-[9px] uppercase tracking-widest text-muted-foreground font-bold px-2 pt-0.5 text-left flex items-center justify-between w-full cursor-pointer"
        >
           <span>Layers</span>
           <svg className={`w-3 h-3 ml-2 transition-transform ${isLayerMenuOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7"></path></svg>
        </button>
        <div className="flex flex-col gap-1 w-36 sm:w-40 transition-all duration-300">
          {(Object.keys(FIELD_STYLE) as WeatherLayer[]).map((item) => {
            const isSelected = layer === item;
            if (!isLayerMenuOpen && !isSelected) return null;
            
            return (
              <button
                key={item}
                type="button"
                aria-pressed={isSelected}
                onClick={(event) => {
                  event.stopPropagation();
                  setLayer(item);
                  if (isLayerMenuOpen) setIsLayerMenuOpen(false);
                  else setIsLayerMenuOpen(true);
                }}
                className={`flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-mono transition-all ${
                  isSelected
                    ? "bg-primary/25 text-white border border-primary/50 shadow-md font-bold"
                    : "text-foreground/80 hover:bg-white/10 hover:text-white font-medium"
                }`}
              >
                <div className="flex items-center gap-2.5 truncate">
                  <span className={`shrink-0 ${isSelected ? "text-primary" : "text-foreground/70"}`}>{FIELD_STYLE[item].icon}</span>
                  <span className="truncate">{FIELD_STYLE[item].label}</span>
                </div>
                {isSelected && isLayerMenuOpen && <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0 shadow-sm" />}
              </button>
            );
          })}
        </div>
        {isLayerMenuOpen && (
          <div className="mt-0.5 text-center border-t border-white/10 pt-1.5 animate-in fade-in duration-200">
            <span className="font-mono text-[9px] font-semibold text-foreground/80 tracking-tighter block">{active.range.replace(" — ", "-")}</span>
          </div>
        )}
      </div>

      {/* Wind Altitude Sub-panel (Opens when layer === "wind") */}
      {layer === "wind" && (
        <div
          className="glass-sheet absolute left-44 top-[4.5rem] z-[500] sm:left-52 sm:top-24 p-2 flex flex-col gap-1.5 rounded-2xl border border-border/60 backdrop-blur-2xl shadow-2xl animate-in fade-in slide-in-from-left-2 duration-300 font-mono text-xs bg-panel/95"
          onPointerDown={(event) => event.stopPropagation()}
          onMouseEnter={() => setIsWindMenuOpen(true)}
          onMouseLeave={() => setIsWindMenuOpen(false)}
        >
          <button 
             onClick={() => setIsWindMenuOpen(!isWindMenuOpen)}
             className="text-[9px] uppercase tracking-widest text-muted-foreground font-bold px-2 pt-0.5 text-left flex items-center justify-between w-full cursor-pointer"
          >
             <span>Altitude</span>
             <svg className={`w-3 h-3 ml-2 transition-transform ${isWindMenuOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7"></path></svg>
          </button>
          <div className="flex flex-col gap-1 w-40 sm:w-44 transition-all duration-300">
            {windLevels.map((item) => {
              const isSelected = windLevel === item.level;
              if (!isWindMenuOpen && !isSelected) return null;

              return (
                <button
                  key={item.level}
                  type="button"
                  onClick={() => {
                    onWindLevelChange?.(item.level);
                    if (isWindMenuOpen) setIsWindMenuOpen(false);
                    else setIsWindMenuOpen(true);
                  }}
                  className={`flex items-center justify-between px-2.5 py-1.5 rounded-xl text-left transition-all ${isSelected ? "bg-primary/20 text-primary border border-primary/40 font-bold" : "text-foreground/80 hover:bg-foreground/10 hover:text-foreground"}`}
                >
                  <span>{item.label}</span>
                  {isSelected && isWindMenuOpen && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}