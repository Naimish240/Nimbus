import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useMemo, useRef, useState, useEffect } from "react";
import {
  Compass, Map, Settings, Play, Pause, Search, Navigation, Eye, Wind, Cloud, CloudRain,
  Globe, Crosshair, Layers, ChevronRight, BarChart2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { LayerToggles, WeatherFeature, WeatherGlobeHandle } from "@/components/WeatherGlobe";

import SoundingChart, { SoundingPoint } from "@/components/SoundingChart";

const WeatherGlobe = lazy(() => import("@/components/WeatherGlobe"));
const WeatherMap2D = lazy(() => import("@/components/WeatherMap2D"));

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Nimbus - 3D Atmospheric Weather" },
      { name: "description", content: "Explore high-fidelity 3D atmospheric weather, volumetric clouds, precipitation radar heatmaps, and wind vectors." },
    ],
  }),
  component: AtmosphericFinder,
});

function AtmosphericFinder() {
  const [hour, setHour] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [feature, setFeature] = useState<WeatherFeature | null>(null);
  const [layerToggles, setLayerToggles] = useState<LayerToggles>({
    clouds: true,
    rain: true,
    wind: true,
    visibility: true,
  });

  const [altitude, setAltitude] = useState(6200);
  const [azimuth, setAzimuth] = useState(20);
  const [tilt, setTilt] = useState(-25);
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [searchQuery, setSearchQuery] = useState("");

  const [selectedProfile, setSelectedProfile] = useState<{ lat: number; lon: number } | null>(null);
  const [location, setLocation] = useState<{ lon: number; lat: number }>({ lon: 7.45, lat: 46.21 });

  const globeRef = useRef<WeatherGlobeHandle>(null);
  const [forecastData, setForecastData] = useState<any[] | null>(null);
  const [forecastModel, setForecastModel] = useState<string>("gfs");
  const [windLevel, setWindLevel] = useState<number>(0);
  const [windLevels, setWindLevels] = useState<any[]>([]);
  const [gridLats, setGridLats] = useState<number[]>([]);
  const [gridLons, setGridLons] = useState<number[]>([]);

  const [mapBounds, setMapBounds] = useState<{ min_lat: number; max_lat: number; min_lon: number; max_lon: number } | null>(null);
  const [mapZoom, setMapZoom] = useState<number | null>(null);

  const initTime = useMemo(() => {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    return d;
  }, []);

  const timestamps = useMemo(() => {
    return Array.from({ length: 25 }, (_, i) => {
      return new Date(initTime.getTime() + i * 3600000);
    });
  }, [initTime]);

  const currentTime = useMemo(() => {
    return timestamps[hour] ?? timestamps[0] ?? new Date();
  }, [timestamps, hour]);

  // Auto Playback Loop
  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => {
      setHour((prev) => (prev + 1) % 25);
    }, 1800);
    return () => clearInterval(interval);
  }, [isPlaying]);

  const [soundingData, setSoundingData] = useState<SoundingPoint[] | null>(null);

  useEffect(() => {
    if (!selectedProfile) {
      setSoundingData(null);
      return;
    }
    const targetTimeStr = currentTime.toISOString();
    const url = `http://localhost:8000/forecasts/${forecastModel}/profile?lat=${selectedProfile.lat}&lon=${selectedProfile.lon}&target_time=${encodeURIComponent(targetTimeStr)}`;
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("Profile error");
        return res.json();
      })
      .then((data) => setSoundingData(data.sounding))
      .catch((err) => console.error("Profile API error:", err));
  }, [selectedProfile, forecastModel, hour, currentTime]);

  useEffect(() => {
    const targetTimeStr = currentTime.toISOString();
    let url = `http://localhost:8000/forecasts/${forecastModel}/global?target_time=${encodeURIComponent(targetTimeStr)}`;
    if (mapBounds && mapZoom !== null) {
      url += `&min_lat=${mapBounds.min_lat}&max_lat=${mapBounds.max_lat}&min_lon=${mapBounds.min_lon}&max_lon=${mapBounds.max_lon}&zoom=${mapZoom}`;
    }
    if (windLevel > 0) {
      url += `&wind_level=${windLevel}`;
    }
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("Forecast data missing");
        return res.json();
      })
      .then((data) => {
        setForecastData(data.data);
        if (data.wind_levels) setWindLevels(data.wind_levels);
        if (data.lats) setGridLats(data.lats);
        if (data.lons) setGridLons(data.lons);
      })
      .catch((err) => console.error("Forecast API error:", err));
  }, [forecastModel, hour, currentTime, mapBounds, mapZoom, windLevel]);

  const [heatmapIntensity, setHeatmapIntensity] = useState<number>(0.50);

  const toggleLayer = (key: keyof LayerToggles) => {
    setLayerToggles((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    const parts = searchQuery.split(",").map((p) => parseFloat(p.trim()));
    if (parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined && !isNaN(parts[0]) && !isNaN(parts[1])) {
      setLocation({ lat: parts[0], lon: parts[1] });
    } else {
      setLocation({ lat: 46.21, lon: 7.45 });
    }
  };

  const nearestData = useMemo(() => {
    if (!forecastData || forecastData.length === 0) return null;
    let minDist = Infinity;
    let closest = null;
    for (const pt of forecastData) {
      const d = Math.hypot(pt.lon - location.lon, pt.lat - location.lat);
      if (d < minDist) {
        minDist = d;
        closest = pt;
      }
    }
    return closest;
  }, [location, forecastData]);

  const timeText = currentTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dateText = currentTime.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

  return (
    <main className="relative h-[100dvh] w-screen overflow-hidden bg-background font-sans text-foreground select-none">
      <Suspense fallback={<div className="absolute inset-0 bg-background" />}>
        {view === "2d" ? (
          <WeatherMap2D
            center={location}
            hour={hour}
            forecastData={forecastData}
            selectedProfile={selectedProfile}
            windLevel={windLevel}
            onWindLevelChange={setWindLevel}
            onDropPoint={(pt) => { setLocation(pt); setView("3d"); }}
            onMapClick={(point) => setSelectedProfile((prev) => (prev ? null : point))}
            registerResolver={() => {}}
            onBoundsChange={(bounds, zoom) => {
              setMapBounds(bounds);
              setMapZoom(zoom);
            }}
          />
        ) : (
          <WeatherGlobe
            ref={globeRef}
            hour={hour}
            visibility={layerToggles.visibility}
            layerToggles={layerToggles}
            heatmapIntensity={heatmapIntensity}
            entry={location}
            forecastData={forecastData}
            windLevels={windLevels}
            gridLats={gridLats}
            gridLons={gridLons}
            onFeature={setFeature}
            onLocation={(pt) => setLocation(pt)}
            onCameraMove={(alt, az, t) => {
              setAltitude(alt);
              setAzimuth(az);
              setTilt(t);
            }}
          />
        )}
      </Suspense>

      <div className="atmosphere-vignette pointer-events-none absolute inset-0" />

      {/* ── TOP HEADER BAR ─────────────────────────────────────────────────── */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between p-4 sm:p-6">
        <div className="glass-pill pointer-events-auto flex items-center gap-3 px-4 py-2 text-foreground shadow-2xl">
          <span className="text-primary"><Compass className="h-5 w-5" /></span>
          <div>
            <h1 className="text-sm font-bold tracking-wide">Nimbus</h1>
            <p className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
              {location.lat.toFixed(2)}°N · {location.lon.toFixed(2)}°E
            </p>
          </div>
        </div>

        {/* Header Right Actions */}
        <div className="pointer-events-auto flex items-center gap-2">
          {/* Layer Toggle Bar */}
          {view === "3d" && (
            <div className="glass-pill flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono">
              <button
                type="button"
                onClick={() => toggleLayer("clouds")}
                className={`flex items-center gap-1 px-2 py-1 rounded-lg transition-colors ${layerToggles.clouds ? "bg-primary/20 text-primary font-bold" : "text-muted-foreground hover:text-foreground"}`}
              >
                <Cloud className="h-3.5 w-3.5" /> Clouds
              </button>
              <button
                type="button"
                onClick={() => toggleLayer("rain")}
                className={`flex items-center gap-1 px-2 py-1 rounded-lg transition-colors ${layerToggles.rain ? "bg-primary/20 text-primary font-bold" : "text-muted-foreground hover:text-foreground"}`}
              >
                <CloudRain className="h-3.5 w-3.5" /> Rain Radar
              </button>

              {/* Radar Heatmap Intensity Slider */}
              {layerToggles.rain && (
                <div className="flex items-center gap-1.5 border-l border-r border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground">
                  <span>Radar Intensity:</span>
                  <input
                    type="range"
                    min="0.1"
                    max="1.0"
                    step="0.05"
                    value={heatmapIntensity}
                    onChange={(e) => setHeatmapIntensity(Number(e.target.value))}
                    className="w-16 accent-primary cursor-pointer h-1.5 rounded bg-foreground/20"
                  />
                  <span className="font-bold text-foreground w-7">{Math.round(heatmapIntensity * 100)}%</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => toggleLayer("wind")}
                className={`flex items-center gap-1 px-2 py-1 rounded-lg transition-colors ${layerToggles.wind ? "bg-primary/20 text-primary font-bold" : "text-muted-foreground hover:text-foreground"}`}
              >
                <Wind className="h-3.5 w-3.5" /> Wind Vectors
              </button>
              <button
                type="button"
                onClick={() => toggleLayer("visibility")}
                className={`flex items-center gap-1 px-2 py-1 rounded-lg transition-colors ${layerToggles.visibility ? "bg-primary/20 text-primary font-bold" : "text-muted-foreground hover:text-foreground"}`}
              >
                <Eye className="h-3.5 w-3.5" /> Visibility
              </button>
            </div>
          )}

          <Link to="/wrf-config" className="glass-pill px-3 py-2 text-xs font-medium text-foreground hover:text-primary transition-colors flex items-center">
            <Settings className="h-4 w-4" />
          </Link>
          <Button className="glass-pill px-4 py-2 text-xs font-medium" variant="ghost" type="button" onClick={() => setView(view === "3d" ? "2d" : "3d")}>
            {view === "3d" ? <Map className="mr-2 h-4 w-4" /> : <Globe className="mr-2 h-4 w-4" />}
            {view === "3d" ? "MAP VIEW" : "3D GLOBE"}
          </Button>
        </div>
      </header>

      {/* ── ATMOSPHERIC PROFILE SIDE DRAWER ────────────────────────────────── */}
      <aside className={`pointer-events-auto absolute inset-y-0 left-0 z-40 w-[75vw] sm:w-[25vw] transform bg-panel/95 backdrop-blur-2xl border-r border-border/60 transition-transform duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] ${selectedProfile ? "translate-x-0 shadow-2xl" : "-translate-x-full"}`}>
        {selectedProfile && (
          <div className="flex h-full flex-col p-6 overflow-y-auto space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-border/40 shrink-0">
              <div>
                <h2 className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Location Profile</h2>
                <p className="font-mono text-xs font-bold text-foreground mt-0.5">
                  {selectedProfile.lat.toFixed(2)}°N, {selectedProfile.lon.toFixed(2)}°E
                </p>
              </div>
              <button type="button" onClick={() => setSelectedProfile(null)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground transition-colors">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12" /></svg>
              </button>
            </div>

            {/* Launch 3D Globe Button for Selected Location */}
            {view !== "3d" && (
              <Button
                type="button"
                onClick={() => {
                  setLocation({ lat: selectedProfile.lat, lon: selectedProfile.lon });
                  setView("3d");
                }}
                className="w-full justify-center gap-2.5 border border-border/60 bg-foreground/10 hover:bg-primary/20 hover:border-primary/60 hover:text-primary text-foreground font-mono text-xs font-bold py-3 rounded-xl shadow-xl backdrop-blur-xl transition-all hover:scale-[1.02]"
              >
                <Globe className="h-4 w-4 text-primary" /> Launch 3D Globe Here
              </Button>
            )}

            {/* Weather Metrics Summary */}
            {nearestData && (
              <div className="rounded-xl border border-border/50 bg-foreground/5 p-3 font-mono text-xs space-y-2">
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Surface Temp</span>
                  <span className="font-bold text-foreground">{nearestData.t2m ?? "--"}°C</span>
                </div>
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Wind Speed</span>
                  <span className="font-bold text-foreground">{nearestData.u10 ? `${Math.round(Math.hypot(nearestData.u10, nearestData.v10 || 0) * 3.6)} km/h` : "--"}</span>
                </div>
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Cloud Cover</span>
                  <span className="font-bold text-foreground">{nearestData.clouds ?? 0}%</span>
                </div>
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Precipitation</span>
                  <span className="font-bold text-sky-400">{nearestData.precip ?? 0} mm/h</span>
                </div>
              </div>
            )}

            {/* Vertical Sounding Chart */}
            <div className="pt-2 flex flex-col flex-1 min-h-0">
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground block mb-2 shrink-0">Vertical Sounding</span>
              {soundingData && soundingData.length > 0 ? (
                <div className="flex-1 min-h-0 relative">
                  <SoundingChart sounding={soundingData} />
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center rounded-xl border border-dashed border-border/60 bg-foreground/5 min-h-[12rem]">
                  <span className="font-mono text-xs text-muted-foreground animate-pulse">Loading Vertical Sounding...</span>
                </div>
              )}
            </div>
          </div>
        )}
      </aside>

      {/* ── BOTTOM TIMELINE SHEET & COLOR LEGEND ──────────────────────────── */}
      <section className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex flex-col items-center gap-3 px-4">
        <div className="glass-sheet pointer-events-auto w-full max-w-xl rounded-3xl border border-border/60 p-5 shadow-2xl relative overflow-hidden backdrop-blur-2xl">
          <div className="mb-3 flex items-center justify-between px-1">
            <div className="flex items-center gap-3">
              <div>
                <Select value={forecastModel} onValueChange={setForecastModel}>
                  <SelectTrigger className="h-auto border-none bg-transparent p-0 font-mono text-sm font-bold text-foreground focus:ring-0">
                    <SelectValue placeholder="Model" />
                  </SelectTrigger>
                  <SelectContent className="bg-panel/90 backdrop-blur-2xl border-border/60 text-foreground">
                    <SelectItem value="gfs">GFS (0.25°)</SelectItem>
                    <SelectItem value="ifs">IFS (0.4°)</SelectItem>
                  </SelectContent>
                </Select>
                <p className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">Forecast Hours</p>
              </div>
            </div>

            <div className="text-right font-mono">
              <span className="block text-[10px] text-muted-foreground uppercase">{dateText}</span>
              <span className="text-xl font-bold text-foreground">{timeText}</span>
            </div>
          </div>

          {/* Timeline Slider */}
          <div className="relative mt-2">
            <input
              type="range"
              min="0"
              max="24"
              step="1"
              value={hour}
              onChange={(e) => setHour(Number(e.target.value))}
              className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
            />
            <div className="mt-1 flex justify-between font-mono text-[9px] uppercase tracking-widest text-muted-foreground px-1">
              <span>Now</span>
              <span>+6h</span>
              <span>+12h</span>
              <span>+18h</span>
              <span>+24h</span>
            </div>
          </div>
        </div>

        {/* Bottom Weather Ramps Legend */}
        {view === "3d" && (
          <div className="glass-pill pointer-events-auto flex items-center gap-6 px-5 py-2 text-[10px] font-mono text-muted-foreground shadow-xl">
            <div className="flex items-center gap-2">
              <span>Rain (mm/h)</span>
              <div className="h-2 w-20 rounded-full bg-gradient-to-r from-blue-500 via-emerald-400 via-yellow-400 to-red-500" />
            </div>
            <div className="flex items-center gap-2">
              <span>Cloud Cover</span>
              <div className="h-2 w-20 rounded-full bg-gradient-to-r from-slate-900 via-slate-400 to-white" />
            </div>
            <div className="flex items-center gap-2">
              <span>Wind (m/s)</span>
              <div className="h-2 w-20 rounded-full bg-gradient-to-r from-teal-400 via-yellow-400 to-rose-500" />
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
