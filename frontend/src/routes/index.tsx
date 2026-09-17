import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useMemo, useRef, useState, useEffect } from "react";
import {
  Compass, Map, Settings, Play, Pause, Search, Navigation, Eye, Wind, Cloud, CloudRain,
  Globe, Crosshair, Layers, ChevronRight, ChevronLeft, ChevronUp, ChevronDown, Plus, Minus, BarChart2,
  Thermometer, Droplets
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
import type { WeatherLayer } from "@/components/WeatherMap2D";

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
  const [bottomPage, setBottomPage] = useState<0 | 1 | 2>(0); // 0 = timeline, 1 = camera, 2 = layers
  const [map2DLayer, setMap2DLayer] = useState<WeatherLayer>("temperature");

  useEffect(() => {
    if (view === "2d" && bottomPage === 2) {
      setBottomPage(1);
    }
  }, [view, bottomPage]);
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

  const [profileData, setProfileData] = useState<any | null>(null);

  useEffect(() => {
    if (!selectedProfile) {
      setProfileData(null);
      return;
    }
    const targetTimeStr = currentTime.toISOString();
    const API_BASE_URL = import.meta.env.VITE_API_URL || "http://192.168.1.4:8000";
    const url = `${API_BASE_URL}/forecasts/${forecastModel}/profile?lat=${selectedProfile.lat}&lon=${selectedProfile.lon}&target_time=${encodeURIComponent(targetTimeStr)}`;
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("Profile error");
        return res.json();
      })
      .then((data) => setProfileData(data))
      .catch((err) => console.error("Profile API error:", err));
  }, [selectedProfile, forecastModel, hour, currentTime]);

  useEffect(() => {
    let cancelled = false;
    // Snapshot the bounds at request time so we can detect staleness
    const requestBounds = mapBounds;
    const requestZoom = mapZoom;

    const targetTimeStr = currentTime.toISOString();
    const API_BASE_URL = import.meta.env.VITE_API_URL || "http://192.168.1.4:8000";
    let url = `${API_BASE_URL}/forecasts/${forecastModel}/global?target_time=${encodeURIComponent(targetTimeStr)}`;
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
        // Discard stale response if bounds changed while we were fetching
        if (cancelled) return;
        setForecastData(data.data);
        if (data.wind_levels) setWindLevels(data.wind_levels);
        if (data.lats) setGridLats(data.lats);
        if (data.lons) setGridLons(data.lons);
      })
      .catch((err) => console.error("Forecast API error:", err));

    return () => { cancelled = true; };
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
            layer={map2DLayer}
            onDropPoint={(pt) => { setLocation(pt); setView("3d"); }}
            onMapClick={(point) => setSelectedProfile((prev) => (prev ? null : point))}
            registerResolver={() => { }}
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
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col sm:flex-row items-start justify-between p-4 sm:p-6 gap-4">
        <div className="flex w-full sm:w-auto justify-between items-start">
          <div className="glass-pill pointer-events-auto flex items-center gap-3 px-4 py-2 text-foreground shadow-2xl">
            <span className="text-primary"><Compass className="h-5 w-5" /></span>
            <div>
              <h1 className="text-sm font-bold tracking-wide">Nimbus</h1>
              <p className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
                {location.lat.toFixed(2)}°N · {location.lon.toFixed(2)}°E
              </p>
            </div>
          </div>
          <div className="flex sm:hidden pointer-events-auto gap-2">
            <Link to="/wrf-config" className="glass-pill px-3 py-2 text-xs font-medium text-foreground hover:text-primary transition-colors flex items-center">
              <Settings className="h-4 w-4" />
            </Link>
            <Button className="glass-pill px-3 py-2 text-xs font-medium" variant="ghost" type="button" onClick={() => setView(view === "3d" ? "2d" : "3d")}>
              {view === "3d" ? <Map className="h-4 w-4" /> : <Globe className="h-4 w-4" />}
            </Button>
          </div>
        </div>

        {/* Header Right Actions */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 justify-end w-full sm:w-auto">

          <div className="hidden sm:flex items-center gap-2">
            <Link to="/wrf-config" className="glass-pill px-3 py-2 text-xs font-medium text-foreground hover:text-primary transition-colors flex items-center">
              <Settings className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </header>

      {/* ── ATMOSPHERIC PROFILE SIDE DRAWER ────────────────────────────────── */}
      <aside className={`pointer-events-auto absolute inset-y-0 left-0 z-40 w-[75vw] sm:w-[25vw] transform bg-panel/95 backdrop-blur-2xl border-r border-border/60 transition-transform duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] ${selectedProfile ? "translate-x-0 shadow-2xl" : "-translate-x-full"}`}>
        {selectedProfile && (
          <div className="flex h-full flex-col p-6 overflow-y-auto space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-border/40 shrink-0">
              <div>
                <h2 className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Selected Location</h2>
                <p className="font-mono text-xs font-bold text-foreground mt-0.5">
                  {selectedProfile.lat.toFixed(4)}°N, {selectedProfile.lon.toFixed(4)}°E
                </p>
                {profileData?.nearest_grid && (
                  <>
                    <h2 className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground mt-2">Nearest Grid Point</h2>
                    <p className="font-mono text-[10px] font-medium text-foreground/70">
                      {profileData.nearest_grid.lat.toFixed(4)}°N, {profileData.nearest_grid.lon.toFixed(4)}°E
                    </p>
                  </>
                )}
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

            {/* Weather Metrics Summary (Exact point interpolation) */}
            {profileData?.surface && (
              <div className="rounded-xl border border-border/50 bg-foreground/5 p-3 font-mono text-xs space-y-2">
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Surface Temp</span>
                  <span className="font-bold text-foreground">{profileData.surface.t2m ?? "--"}°C</span>
                </div>
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Wind</span>
                  <span className="font-bold text-foreground">{profileData.surface.u10 !== undefined ? (() => {
                    const u = profileData.surface.u10;
                    const v = profileData.surface.v10 || 0;
                    const dirDeg = Math.round((Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360);
                    const speed = Math.round(Math.hypot(u, v) * 3.6);
                    return `${speed} km/h ${dirDeg}°`;
                  })() : "--"}</span>
                </div>
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Cloud Cover</span>
                  <span className="font-bold text-foreground">{profileData.surface.clouds ?? 0}%</span>
                </div>
                <div className="flex justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Precipitation</span>
                  <span className="font-bold text-foreground">{profileData.surface.precip ?? 0} mm/h</span>
                </div>
              </div>
            )}

            {/* Vertical Sounding Chart */}
            <div className="pt-2 flex flex-col flex-1 min-h-0">
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground block mb-2 shrink-0">Vertical Sounding</span>
              {profileData?.sounding && profileData.sounding.length > 0 ? (
                <div className="flex-1 min-h-0 relative">
                  <SoundingChart sounding={profileData.sounding} />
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

      {/* ── BOTTOM SHEET: SWIPEABLE PAGES (Timeline | Camera | Layers) ───────── */}
      <section className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex flex-col items-center gap-3 px-4">
        <div className="relative w-full max-w-xl flex items-center gap-2 pointer-events-none">
          {/* Left Navigation Arrow */}
          <button
            type="button"
            onClick={() => setBottomPage(bottomPage === 0 ? (view === "3d" ? 2 : 1) : (bottomPage - 1) as 0|1|2)}
            className="pointer-events-auto shrink-0 p-2 rounded-full glass-pill transition-opacity opacity-100 hover:bg-white/10"
          >
            <ChevronLeft className="h-6 w-6 text-white" />
          </button>

          <div
            className="glass-sheet pointer-events-auto w-full rounded-3xl border border-border/60 shadow-2xl relative overflow-hidden backdrop-blur-2xl flex-1"
            onPointerDown={(e) => {
              (e.currentTarget as any)._swipeX = e.clientX;
            }}
            onPointerUp={(e) => {
              const startX = (e.currentTarget as any)._swipeX;
              const endX = e.clientX;
              if (startX == null || endX == null) return;
              const dx = endX - startX;
              const maxPage = view === "3d" ? 2 : 1;
              if (dx < -50) setBottomPage(bottomPage === maxPage ? 0 : (bottomPage + 1) as 0 | 1 | 2);
              if (dx > 50) setBottomPage(bottomPage === 0 ? maxPage : (bottomPage - 1) as 0 | 1 | 2);
              (e.currentTarget as any)._swipeX = null;
            }}
          >
          {/* Page indicator dots */}
          <div className="flex justify-center gap-1.5 pt-3 pb-1">
            <button type="button" onClick={() => setBottomPage(0)} className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 0 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`} />
            <button type="button" onClick={() => setBottomPage(1)} className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 1 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`} />
            {view === "3d" && (
              <button type="button" onClick={() => setBottomPage(2)} className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 2 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`} />
            )}
          </div>

          {/* Sliding pages container */}
          <div className="relative">
            <div
              className="flex transition-transform duration-400 ease-[cubic-bezier(0.32,0.72,0,1)]"
              style={{ transform: `translateX(-${bottomPage * 100}%)` }}
            >
              {/* PAGE 0: Timeline */}
              <div className="w-full flex-shrink-0 p-5">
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
                <div className="relative mt-2">
                  <input
                    type="range" min="0" max="24" step="1" value={hour}
                    onChange={(e) => setHour(Number(e.target.value))}
                    className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                  />
                  <div className="mt-1 flex justify-between font-mono text-[9px] uppercase tracking-widest text-muted-foreground px-1">
                    <span>Now</span><span>+6h</span><span>+12h</span><span>+18h</span><span>+24h</span>
                  </div>
                </div>
              </div>

              {/* PAGE 1: Camera Controls (only rendered in 3D) */}
              {view === "3d" && (
                <div className="w-full flex-shrink-0 p-5">
                  <div className="flex flex-col gap-5 w-full px-2">
                    {/* Pan Slider */}
                    <div className="flex flex-col gap-2">
                      <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                        <span>Pan (Azimuth)</span>
                        <span className="text-foreground font-bold">{Math.round(azimuth)}°</span>
                      </div>
                      <input
                        type="range" min="0" max="360" step="1" value={Math.round(azimuth)}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setAzimuth(val);
                          globeRef.current?.setAzimuth(val);
                        }}
                        className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                      />
                    </div>

                    {/* Tilt Slider */}
                    <div className="flex flex-col gap-2">
                      <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                        <span>Tilt</span>
                        <span className="text-foreground font-bold">{Math.round(tilt)}°</span>
                      </div>
                      <input
                        type="range" min="-88" max="-5" step="1" value={Math.round(tilt)}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setTilt(val);
                          globeRef.current?.setTilt(val);
                        }}
                        className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                      />
                    </div>

                    {/* Zoom Slider */}
                    <div className="flex flex-col gap-2">
                      <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                        <span>Zoom (Altitude)</span>
                        <span className="text-foreground font-bold">{Math.round(altitude)}m</span>
                      </div>
                      <input
                        type="range" min="300" max="10000" step="100" value={Math.round(altitude)}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setAltitude(val);
                          globeRef.current?.setAltitude(val);
                        }}
                        className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* PAGE 2: Layers (rendered in both 2D and 3D, becomes index 1 in 2D mode) */}
              <div className="w-full flex-shrink-0 p-5 flex flex-col justify-center gap-5">
                {view === "3d" ? (
                  <div className="flex justify-center items-center gap-4 text-xs font-mono">
                    <button
                      type="button"
                      onClick={() => toggleLayer("clouds")}
                      className={`flex flex-col items-center gap-2 p-3 w-16 rounded-2xl transition-all ${layerToggles.clouds ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <Cloud className="h-6 w-6" /> <span>Clouds</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleLayer("rain")}
                      className={`flex flex-col items-center gap-2 p-3 w-16 rounded-2xl transition-all ${layerToggles.rain ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <CloudRain className="h-6 w-6" /> <span>Rain</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleLayer("wind")}
                      className={`flex flex-col items-center gap-2 p-3 w-16 rounded-2xl transition-all ${layerToggles.wind ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <Wind className="h-6 w-6" /> <span>Wind</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleLayer("visibility")}
                      className={`flex flex-col items-center gap-2 p-3 w-16 rounded-2xl transition-all ${layerToggles.visibility ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <Eye className="h-6 w-6" /> <span>Vis</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex justify-center items-center gap-2 sm:gap-4 text-[10px] sm:text-xs font-mono">
                    <button
                      type="button"
                      onClick={() => setMap2DLayer("temperature")}
                      className={`flex flex-col items-center gap-2 p-3 w-14 sm:w-16 rounded-2xl transition-all ${map2DLayer === "temperature" ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <Thermometer className="h-5 w-5 sm:h-6 sm:w-6" /> <span className="truncate w-full text-center">Temp</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMap2DLayer("clouds")}
                      className={`flex flex-col items-center gap-2 p-3 w-14 sm:w-16 rounded-2xl transition-all ${map2DLayer === "clouds" ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <Cloud className="h-5 w-5 sm:h-6 sm:w-6" /> <span className="truncate w-full text-center">Clouds</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMap2DLayer("humidity")}
                      className={`flex flex-col items-center gap-2 p-3 w-14 sm:w-16 rounded-2xl transition-all ${map2DLayer === "humidity" ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <Droplets className="h-5 w-5 sm:h-6 sm:w-6" /> <span className="truncate w-full text-center">Humid</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMap2DLayer("precipitation")}
                      className={`flex flex-col items-center gap-2 p-3 w-14 sm:w-16 rounded-2xl transition-all ${map2DLayer === "precipitation" ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <CloudRain className="h-5 w-5 sm:h-6 sm:w-6" /> <span className="truncate w-full text-center">Rain</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMap2DLayer("wind")}
                      className={`flex flex-col items-center gap-2 p-3 w-14 sm:w-16 rounded-2xl transition-all ${map2DLayer === "wind" ? "bg-primary/20 text-primary border border-primary/30 shadow-[0_0_15px_rgba(255,255,255,0.1)]" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                    >
                      <Wind className="h-5 w-5 sm:h-6 sm:w-6" /> <span className="truncate w-full text-center">Wind</span>
                    </button>
                  </div>
                )}

                {/* Radar Heatmap Intensity Slider for 3D Mode */}
                {view === "3d" && layerToggles.rain && (
                  <div className="flex flex-col gap-2 px-6 mt-2">
                    <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                      <span>Radar Intensity</span>
                      <span className="text-foreground font-bold">{Math.round(heatmapIntensity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min="0.1"
                      max="1.0"
                      step="0.05"
                      value={heatmapIntensity}
                      onChange={(e) => setHeatmapIntensity(Number(e.target.value))}
                      className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                    />
                  </div>
                )}
                
                {/* Wind Altitude Slider for 2D Mode */}
                {view === "2d" && map2DLayer === "wind" && (
                  <div className="flex flex-col gap-2 px-6 mt-2">
                    <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                      <span>Altitude Level</span>
                      <span className="text-foreground font-bold">{windLevel === 0 ? "Surface" : `${windLevel} hPa`}</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="4"
                      step="1"
                      value={windLevel === 0 ? 0 : windLevel === 850 ? 1 : windLevel === 500 ? 2 : windLevel === 300 ? 3 : 4}
                      onChange={(e) => {
                         const val = Number(e.target.value);
                         const levels = [0, 850, 500, 300, 200];
                         setWindLevel(levels[val]);
                      }}
                      className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>          
          {/* Right Navigation Arrow */}
          <button
            type="button"
            onClick={() => setBottomPage(bottomPage === (view === "3d" ? 2 : 1) ? 0 : (bottomPage + 1) as 0|1|2)}
            className="pointer-events-auto shrink-0 p-2 rounded-full glass-pill transition-opacity opacity-100 hover:bg-white/10"
          >
            <ChevronRight className="h-6 w-6 text-white" />
          </button>
        </div>

        {/* Bottom Weather Ramps Legend */}
        {view === "3d" && (
          <div className="glass-pill pointer-events-auto flex flex-wrap justify-center items-center gap-3 sm:gap-6 px-4 py-2 text-[10px] font-mono text-muted-foreground shadow-xl max-w-full">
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
