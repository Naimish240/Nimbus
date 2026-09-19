import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useMemo, useRef, useState, useEffect } from "react";
import {
  Compass,
  Map,
  Settings,
  Play,
  Pause,
  Search,
  Navigation,
  Eye,
  Wind,
  Cloud,
  CloudRain,
  Globe,
  Crosshair,
  Layers,
  ChevronRight,
  ChevronLeft,
  ChevronUp,
  ChevronDown,
  Plus,
  Minus,
  Thermometer,
  Droplets,
  Activity,
  Sparkles,
  Zap,
  Shield,
  Info,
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
import SoundingChart from "@/components/SoundingChart";
import { SettingsModal } from "@/components/SettingsModal";
import { getApiBaseUrl } from "@/lib/config";
import { startAppWalkthrough } from "@/lib/walkthrough";

const WeatherGlobe = lazy(() => import("@/components/WeatherGlobe"));
const WeatherMap2D = lazy(() => import("@/components/WeatherMap2D"));

export const Route = createFileRoute("/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tour?: boolean | undefined; settings?: boolean | undefined } => ({
    tour: search["tour"] === true || search["tour"] === "true" ? true : undefined,
    settings: search["settings"] === true || search["settings"] === "true" ? true : undefined,
  }),
  ssr: false,
  head: () => ({
    meta: [
      { title: "Nimbus - 3D Atmospheric Weather" },
      {
        name: "description",
        content:
          "Explore high-fidelity 3D atmospheric weather, volumetric clouds, precipitation radar heatmaps, and wind vectors.",
      },
    ],
  }),
  component: AtmosphericFinder,
});

function AtmosphericFinder() {
  const navigate = useNavigate();
  const searchParams = Route.useSearch() as { tour?: boolean; settings?: boolean };
  const [settingsOpen, setSettingsOpen] = useState(Boolean(searchParams?.settings));
  useEffect(() => {
    if (searchParams?.settings) setSettingsOpen(true);
  }, [searchParams?.settings]);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
    if (searchParams?.settings) {
      navigate({ search: (prev: any) => ({ ...prev, settings: undefined }), replace: true });
    }
  }, [navigate, searchParams?.settings]);

  const [hour, setHour] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [feature, setFeature] = useState<WeatherFeature | null>(null);

  // Mutually exclusive scalar heatmaps: only one of rain, temp, or humidity can be active
  const [layerToggles, setLayerToggles] = useState<LayerToggles>({
    clouds: true,
    rain: true,
    temp: false,
    humidity: false,
    wind: true,
    visibility: true,
    roads: false,
  });

  const [altitude, setAltitude] = useState(6200);
  const [azimuth, setAzimuth] = useState(20);
  const [tilt, setTilt] = useState(-25);
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [bottomPage, setBottomPage] = useState<0 | 1 | 2>(0); // 0 = timeline, 1 = camera, 2 = layers

  const [mobilePinTab, setMobilePinTab] = useState<"overview" | "chart">("overview");
  const [selectedProfile, setSelectedProfile] = useState<{ lat: number; lon: number } | null>(null);
  const [location, setLocation] = useState<{ lon: number; lat: number }>({
    lon: 78.96,
    lat: 20.59,
  });

  const globeRef = useRef<WeatherGlobeHandle>(null);
  const [forecastData, setForecastData] = useState<any[] | null>(null);
  const [forecastModel, setForecastModel] = useState<string>(() => {
    try {
      return localStorage.getItem("nimbus_forecast_model") || "gfs";
    } catch {
      return "gfs";
    }
  });
  const [windLevels, setWindLevels] = useState<any[]>([]);
  const [gridLats, setGridLats] = useState<number[]>([]);
  const [gridLons, setGridLons] = useState<number[]>([]);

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

  const handleRunTour = useCallback(() => {
    startAppWalkthrough({
      onOpenPin: () => {
        setSelectedProfile({ lat: 20.59, lon: 78.96 });
        setMobilePinTab("overview");
      },
      onShowOverview: () => {
        setMobilePinTab("overview");
      },
      onShowSoundingChart: () => {
        setMobilePinTab("chart");
      },
      onLaunch3D: () => {
        setLocation({ lat: 20.59, lon: 78.96 });
        setView("3d");
        setSelectedProfile(null);
      },
      onShowTimeline: () => {
        setBottomPage(0);
      },
      onShowLayers: () => {
        setBottomPage(2);
      },
      onReturnTo2D: () => {
        setView("2d");
        setSelectedProfile(null);
      },
    });
  }, []);

  // Launch walkthrough tour if query param ?tour=true is set
  useEffect(() => {
    if (!searchParams?.tour) return;
    const timer = setTimeout(() => {
      handleRunTour();
    }, 700);
    return () => clearTimeout(timer);
  }, [searchParams, handleRunTour]);

  // Auto Playback Loop
  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => {
      setHour((prev) => (prev + 1) % 25);
    }, 1800);
    return () => clearInterval(interval);
  }, [isPlaying]);

  const [profileData, setProfileData] = useState<any | null>(null);

  const [profileLoading, setProfileLoading] = useState(false);

  // Active focal coordinate: pinned point in 2D or active focal coordinate in 3D
  const activeCoord = selectedProfile || location;

  // Fetch point profile for active coordinate & current time (preserves data between 2D and 3D)
  useEffect(() => {
    if (!activeCoord) return;
    setProfileLoading(true);
    let cancelled = false;

    const targetTimeStr = currentTime.toISOString();
    const baseUrl = getApiBaseUrl();
    const url = `${baseUrl}/forecasts/${forecastModel}/profile?lat=${activeCoord.lat}&lon=${activeCoord.lon}&target_time=${encodeURIComponent(targetTimeStr)}`;

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("Profile error");
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        setProfileData(data);
        setProfileLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Profile API error:", err);
        setProfileLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeCoord.lat, activeCoord.lon, forecastModel, hour, currentTime]);

  // Fetch 3D global forecast grid (only when 3D globe is active to prevent redundant 2D calls)
  useEffect(() => {
    if (view !== "3d") return;
    let cancelled = false;

    const targetTimeStr = currentTime.toISOString();
    const baseUrl = getApiBaseUrl();
    const url = `${baseUrl}/forecasts/${forecastModel}/global?target_time=${encodeURIComponent(targetTimeStr)}`;

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("Forecast data missing");
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        setForecastData(data.data);
        if (data.wind_levels) setWindLevels(data.wind_levels);
        if (data.lats) setGridLats(data.lats);
        if (data.lons) setGridLons(data.lons);
      })
      .catch((err) => console.error("Forecast API error:", err));

    return () => {
      cancelled = true;
    };
  }, [view, forecastModel, hour, currentTime]);

  const [heatmapIntensity, setHeatmapIntensity] = useState<number>(0.6);

  // Mutually exclusive toggle for scalar heatmaps
  const toggleScalarHeatmap = (type: "rain" | "temp" | "humidity") => {
    setLayerToggles((prev) => {
      const next = { ...prev };
      if (type === "rain") {
        const nextState = !prev.rain;
        next.rain = nextState;
        if (nextState) {
          next.temp = false;
          next.humidity = false;
        }
      } else if (type === "temp") {
        const nextState = !prev.temp;
        next.temp = nextState;
        if (nextState) {
          next.rain = false;
          next.humidity = false;
        }
      } else if (type === "humidity") {
        const nextState = !prev.humidity;
        next.humidity = nextState;
        if (nextState) {
          next.rain = false;
          next.temp = false;
        }
      }
      return next;
    });
  };

  const toggleLayer = (key: keyof LayerToggles) => {
    if (key === "rain" || key === "temp" || key === "humidity") {
      toggleScalarHeatmap(key);
    } else {
      setLayerToggles((prev) => ({ ...prev, [key]: !prev[key] }));
    }
  };

  const timeText = currentTime.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const dateText = currentTime.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  return (
    <main className="relative h-[100dvh] w-screen overflow-hidden bg-background font-sans text-foreground select-none">
      <Suspense fallback={<div className="absolute inset-0 bg-background" />}>
        {view === "2d" ? (
          <div id="tour-2d-map" className="h-full w-full">
            <WeatherMap2D
              center={location}
              selectedProfile={selectedProfile}
              onDropPoint={(pt) => {
                setLocation(pt);
                setView("3d");
              }}
              onMapClick={(point) => {
                setLocation(point);
                setSelectedProfile(point);
              }}
            />
          </div>
        ) : (
          <WeatherGlobe
            ref={globeRef}
            hour={hour}
            currentTime={currentTime}
            pointWeather={profileData}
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
            onOpenSounding={() => setSelectedProfile({ lat: location.lat, lon: location.lon })}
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
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between p-4 sm:p-6 gap-4">
        <div
          id="tour-brand-header"
          className="glass-pill pointer-events-auto flex items-center gap-3 px-4 py-2 text-foreground shadow-2xl"
        >
          <span className="text-primary">
            <Compass className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-sm font-bold tracking-wide">Nimbus</h1>
            <p className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
              {location.lat.toFixed(2)}°N · {location.lon.toFixed(2)}°E
            </p>
          </div>
        </div>

        {/* Header Right Actions: Return to 2D Map (in 3D mode) & Settings */}
        <div className="pointer-events-auto flex items-center gap-2">
          {view === "3d" && (
            <Button
              id="tour-return-2d-btn"
              className="glass-pill px-3 py-2 text-xs font-mono font-medium flex items-center gap-1.5 text-foreground hover:text-primary transition-colors"
              variant="ghost"
              type="button"
              onClick={() => setView("2d")}
            >
              <Map className="h-4 w-4 text-primary" />
              <span className="hidden sm:inline">Return to Map</span>
            </Button>
          )}

          <button
            id="tour-settings-btn"
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="glass-pill px-3 py-2 text-xs font-mono font-medium text-foreground hover:text-primary transition-colors flex items-center gap-1.5 cursor-pointer"
            title="App Settings & Tour"
          >
            <Settings className="h-4 w-4 text-primary" />
            <span className="hidden sm:inline">Settings</span>
          </button>
        </div>
      </header>

      {/* ── 2D INSTRUCTIONS PANEL (Replaces bottom sheet in 2D) ─────────────── */}
      {view === "2d" && !selectedProfile && (
        <div
          id="tour-2d-instructions"
          className="pointer-events-auto absolute inset-x-0 bottom-6 z-20 flex justify-center px-4"
        >
          <div className="max-w-lg w-full rounded-3xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl p-4 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.5),inset_0_1px_0_0_rgba(255,255,255,0.3)] space-y-3">
            <div className="flex items-center justify-between border-b border-white/15 pb-2">
              <div className="flex items-center gap-2">
                <Compass className="h-4 w-4 text-primary" />
                <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-foreground">
                  How to Use Nimbus
                </h3>
              </div>
              <button
                type="button"
                onClick={() => handleRunTour()}
                className="text-[10px] font-mono text-primary hover:underline flex items-center gap-1 px-2 py-0.5 rounded-lg bg-primary/10 border border-primary/20"
              >
                <Play className="h-3 w-3 fill-current" /> Launch Tour
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono text-muted-foreground">
              <div className="flex items-start gap-2 bg-white/[0.07] p-2.5 rounded-xl border border-white/15 backdrop-blur-xl">
                <span className="text-primary font-bold">1.</span>
                <span>
                  Click anywhere on the map to pin a location & inspect its full vertical sounding
                  profile.
                </span>
              </div>
              <div className="flex items-start gap-2 bg-white/[0.07] p-2.5 rounded-xl border border-white/15 backdrop-blur-xl">
                <span className="text-primary font-bold">2.</span>
                <span>
                  Click &apos;Launch 3D Globe Here&apos; in the pinned analysis to explore it in 3D!
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── FULLSCREEN PINNED PROFILE VIEW (Closes ONLY when 'X' is pressed) ── */}
      {selectedProfile && (
        <div className="fixed inset-0 z-50 p-2 sm:p-4 lg:p-6 flex items-center justify-center backdrop-blur-md bg-white/[0.03] animate-in fade-in duration-200">
          <div className="w-full h-full max-w-7xl max-h-[98dvh] rounded-3xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.5),inset_0_1px_0_0_rgba(255,255,255,0.3)] p-3.5 sm:p-5 lg:p-6 flex flex-col overflow-hidden text-foreground">
            {/* Top Bar with Coordinates, Launch 3D, and 'X' Button */}
            <div className="flex items-center justify-between pb-3 sm:pb-4 border-b border-white/15 shrink-0 gap-2 sm:gap-3">
              <div>
                <span className="font-mono text-[9px] sm:text-[10px] uppercase tracking-widest text-muted-foreground">
                  Pinned Coordinate Analysis
                </span>
                <h2 className="font-mono text-sm sm:text-lg lg:text-xl font-bold text-foreground mt-0.5">
                  {selectedProfile.lat.toFixed(4)}°N, {selectedProfile.lon.toFixed(4)}°E
                </h2>
                {profileData?.nearest_grid && (
                  <p className="font-mono text-[10px] sm:text-[11px] text-muted-foreground hidden sm:block">
                    Nearest Model Grid: {profileData.nearest_grid.lat.toFixed(4)}°N,{" "}
                    {profileData.nearest_grid.lon.toFixed(4)}°E
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                {view === "2d" ? (
                  <Button
                    id="tour-launch-3d-btn"
                    type="button"
                    onClick={() => {
                      setLocation({ lat: selectedProfile.lat, lon: selectedProfile.lon });
                      setView("3d");
                      setSelectedProfile(null);
                    }}
                    className="bg-white/[0.08] hover:bg-white/[0.15] text-foreground font-mono text-[11px] sm:text-xs font-bold py-2 px-3 sm:py-2.5 sm:px-4 rounded-xl border border-white/20 backdrop-blur-xl shadow-lg flex items-center gap-1.5 sm:gap-2 transition-all active:scale-95"
                  >
                    <Globe className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-white" />
                    <span>Launch 3D</span>
                    <span className="hidden sm:inline">Globe Here</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    onClick={() => setSelectedProfile(null)}
                    className="bg-white/[0.08] hover:bg-white/[0.15] text-foreground font-mono text-[11px] sm:text-xs font-bold py-2 px-3 sm:py-2.5 sm:px-4 rounded-xl border border-white/20 backdrop-blur-xl shadow-lg flex items-center gap-1.5 sm:gap-2 transition-all active:scale-95"
                  >
                    <Globe className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-white" />
                    <span>Back to 3D Globe</span>
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedProfile(null)}
                  className="rounded-xl p-2 sm:p-2.5 bg-white/10 text-muted-foreground hover:bg-white/20 hover:text-foreground transition-all border border-white/20"
                  aria-label="Close fullscreen view"
                  title="Close"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-4 w-4 sm:h-5 sm:w-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                  >
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Body: Two-Column Side-by-Side Layout on Desktop, Tabbed on Mobile */}
            <div className="mt-2 sm:mt-4 grid grid-cols-1 lg:grid-cols-12 gap-6 pb-2 flex-1 min-h-0 overflow-hidden items-stretch">
              {/* ── LEFT SIDE: Weather Information & PoD Diagnostics (Overview) ── */}
              <div
                className={`lg:col-span-6 xl:col-span-6 flex flex-col gap-4 overflow-y-auto pr-1 h-full min-h-0 no-scrollbar ${
                  mobilePinTab === "chart" ? "hidden lg:flex" : "flex"
                }`}
              >
                {/* Forecast Time Scrubber Widget (Interactive Timeline on Overview) */}
                <div className="rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg p-3 sm:p-4 font-mono text-xs shrink-0 space-y-3">
                  {/* Header: Play/Pause button + Forecast hour tag + Timestamp */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setIsPlaying(!isPlaying)}
                        className="h-8 w-8 rounded-xl bg-primary/20 hover:bg-primary/30 border border-primary/40 flex items-center justify-center text-primary transition-all active:scale-95 shadow-sm"
                        title={isPlaying ? "Pause automatic playback" : "Play forecast timeline"}
                      >
                        {isPlaying ? (
                          <Pause className="h-4 w-4 fill-primary" />
                        ) : (
                          <Play className="h-4 w-4 fill-primary ml-0.5" />
                        )}
                      </button>
                      <span className="font-bold text-foreground text-xs sm:text-sm">
                        {hour === 0 ? "Now" : `+${hour}h`} Forecast
                      </span>
                    </div>
                    <span className="text-[11px] sm:text-xs text-muted-foreground">
                      {timeText}, {dateText}
                    </span>
                  </div>

                  {/* Slider and -1h / +1h buttons */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={hour <= 0}
                      onClick={() => setHour(Math.max(0, hour - 1))}
                      className="text-[10px] px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-muted-foreground hover:text-foreground border border-white/15 disabled:opacity-30 disabled:pointer-events-none transition-colors shrink-0 font-bold"
                      title="Previous forecast hour (-1h)"
                    >
                      -1h
                    </button>
                    <input
                      type="range"
                      min="0"
                      max="24"
                      step="1"
                      value={hour}
                      onChange={(e) => setHour(Number(e.target.value))}
                      className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-white/10"
                    />
                    <button
                      type="button"
                      disabled={hour >= 24}
                      onClick={() => setHour(Math.min(24, hour + 1))}
                      className="text-[10px] px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-muted-foreground hover:text-foreground border border-white/15 disabled:opacity-30 disabled:pointer-events-none transition-colors shrink-0 font-bold"
                      title="Next forecast hour (+1h)"
                    >
                      +1h
                    </button>
                  </div>

                  {/* Milestone Tick Labels */}
                  <div className="flex justify-between font-mono text-[9px] uppercase tracking-widest text-muted-foreground px-1">
                    <span className={hour === 0 ? "text-primary font-bold" : ""}>NOW</span>
                    <span className={hour === 6 ? "text-primary font-bold" : ""}>+6H</span>
                    <span className={hour === 12 ? "text-primary font-bold" : ""}>+12H</span>
                    <span className={hour === 18 ? "text-primary font-bold" : ""}>+18H</span>
                    <span className={hour === 24 ? "text-primary font-bold" : ""}>+24H</span>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                    <Activity className="h-4 w-4 text-primary" /> Surface & Convective Metrics
                  </span>
                  {profileData?.nearest_grid && (
                    <span className="font-mono text-[10px] text-muted-foreground/80">
                      Grid: {profileData.nearest_grid.lat.toFixed(2)}°N,{" "}
                      {profileData.nearest_grid.lon.toFixed(2)}°E
                    </span>
                  )}
                </div>

                {/* Surface Weather Summary Grid */}
                <div id="tour-pin-metrics">
                  {profileData?.surface ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 font-mono text-xs">
                      <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
                        <span className="text-[10px] text-muted-foreground uppercase block">
                          Surface Temp
                        </span>
                        <span className="text-base font-bold text-foreground mt-1 block">
                          {profileData.surface.t2m ?? "--"}°C
                        </span>
                      </div>
                      <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
                        <span className="text-[10px] text-muted-foreground uppercase block">
                          Humidity (RH)
                        </span>
                        <span className="text-base font-bold text-cyan-400 mt-1 block">
                          {profileData.surface.rh ?? "--"}%
                        </span>
                      </div>
                      <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
                        <span className="text-[10px] text-muted-foreground uppercase block">
                          10m Wind
                        </span>
                        <span className="text-base font-bold text-emerald-400 mt-1 block">
                          {profileData.surface.u10 !== undefined
                            ? (() => {
                                const u = profileData.surface.u10,
                                  v = profileData.surface.v10 || 0;
                                const dirDeg = Math.round(
                                  ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360,
                                );
                                const spd = Math.round(Math.hypot(u, v) * 3.6);
                                return `${spd} km/h ${dirDeg}°`;
                              })()
                            : "--"}
                        </span>
                      </div>
                      <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
                        <span className="text-[10px] text-muted-foreground uppercase block">
                          Rain Rate
                        </span>
                        <span className="text-base font-bold text-blue-400 mt-1 block">
                          {profileData.surface.precip ?? 0} mm/h
                        </span>
                      </div>
                      <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
                        <span className="text-[10px] text-muted-foreground uppercase block">
                          Cloud Cover
                        </span>
                        <span className="text-base font-bold text-slate-200 mt-1 block">
                          {profileData.surface.clouds ?? 0}%
                        </span>
                      </div>
                      <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
                        <span className="text-[10px] text-muted-foreground uppercase block">
                          Visibility
                        </span>
                        <span className="text-base font-bold text-foreground mt-1 block">
                          {profileData.surface.visibility_km ?? 12.4} km
                        </span>
                      </div>
                      <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md col-span-2 sm:col-span-1 xl:col-span-2">
                        <span className="text-[10px] text-muted-foreground uppercase block">
                          Convective CAPE
                        </span>
                        <span className="text-base font-bold text-purple-400 mt-1 block">
                          {profileData.surface.cape ?? 0} J/kg
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 font-mono text-xs">
                      {Array.from({ length: 7 }).map((_, i) => (
                        <div
                          key={i}
                          className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 h-16 animate-pulse"
                        />
                      ))}
                    </div>
                  )}
                </div>

                {/* Probability of Detection (PoD) Cards */}
                <div id="tour-pin-pod">
                  {profileData?.pod ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
                      {/* Lightning PoD Card */}
                      <div className="rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Zap className="h-4 w-4 text-yellow-400" />
                            <span className="font-bold text-foreground uppercase tracking-wider text-xs">
                              Lightning PoD
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-lg text-xs font-bold ${profileData.pod.lightning.pod >= 50 ? "bg-red-500/30 text-red-300 border border-red-500/50" : profileData.pod.lightning.pod >= 25 ? "bg-yellow-500/30 text-yellow-300 border border-yellow-500/50" : "bg-white/10 text-white/70"}`}
                          >
                            {profileData.pod.lightning.pod}% · {profileData.pod.lightning.level}
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground font-sans">
                          Evaluated from convective available potential energy (CAPE:{" "}
                          {profileData.pod.lightning.cape_jkg} J/kg), precipitation downdrafts (
                          {profileData.pod.lightning.precip_mmh} mm/h), and deep cumulonimbus cloud
                          presence.
                        </p>
                      </div>

                      {/* Rainbow PoD Card */}
                      <div className="rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Sparkles className="h-4 w-4 text-pink-400" />
                            <span className="font-bold text-foreground uppercase tracking-wider text-xs">
                              Rainbow PoD
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-lg text-xs font-bold ${profileData.pod.rainbow.pod >= 50 ? "bg-emerald-500/30 text-emerald-300 border border-emerald-500/50" : profileData.pod.rainbow.pod >= 25 ? "bg-cyan-500/30 text-cyan-300 border border-cyan-500/50" : "bg-white/10 text-white/70"}`}
                          >
                            {profileData.pod.rainbow.pod}% · {profileData.pod.rainbow.level}
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground font-sans">
                          Primary optical refraction condition: Sun elevation{" "}
                          {profileData.pod.rainbow.sun_elevation_deg}° (critical limit 42°). Look
                          towards <strong>{profileData.pod.rainbow.direction_label}</strong> with
                          active rain and broken sunlight.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
                      <div className="rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-4 h-24 animate-pulse" />
                      <div className="rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-4 h-24 animate-pulse" />
                    </div>
                  )}
                </div>
              </div>

              {/* ── RIGHT SIDE: Vertical Sounding Chart ── */}
              <div
                className={`lg:col-span-6 xl:col-span-6 flex flex-col h-full min-h-0 overflow-hidden ${
                  mobilePinTab === "overview" ? "hidden lg:flex" : "flex"
                }`}
              >
                <div id="tour-pin-sounding" className="w-full h-full flex-1 min-h-0 flex flex-col">
                  {profileData?.sounding && profileData.sounding.length > 0 ? (
                    <SoundingChart sounding={profileData.sounding} />
                  ) : (
                    <div className="flex-1 min-h-0 flex items-center justify-center rounded-2xl border border-dashed border-white/20 bg-white/[0.07] backdrop-blur-xl p-4">
                      <span className="font-mono text-xs text-muted-foreground animate-pulse">
                        Loading Vertical Sounding Data...
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Mobile Tab Switcher (Docked at the bottom for thumb friendliness) */}
            <div className="flex lg:hidden items-center justify-center p-1 rounded-xl bg-white/[0.06] border border-white/15 font-mono text-xs shrink-0 mt-2">
              <button
                type="button"
                onClick={() => setMobilePinTab("overview")}
                className={`flex-1 py-2 px-3 rounded-lg font-bold transition-all flex items-center justify-center gap-1.5 ${
                  mobilePinTab === "overview"
                    ? "bg-primary text-primary-foreground shadow-md"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Activity className="h-3.5 w-3.5" /> Overview
              </button>
              <button
                type="button"
                onClick={() => setMobilePinTab("chart")}
                className={`flex-1 py-2 px-3 rounded-lg font-bold transition-all flex items-center justify-center gap-1.5 ${
                  mobilePinTab === "chart"
                    ? "bg-primary text-primary-foreground shadow-md"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Thermometer className="h-3.5 w-3.5" /> Sounding Chart
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 3D BOTTOM SHEET (Only rendered in 3D Mode) ────────────────────── */}
      {view === "3d" && (
        <section className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex flex-col items-center gap-2 sm:gap-3 px-2 sm:px-4">
          <div className="relative w-full max-w-xl sm:max-w-2xl flex items-center gap-1.5 sm:gap-2 pointer-events-none">
            {/* Left Navigation Arrow */}
            <button
              type="button"
              onClick={() => setBottomPage(bottomPage === 0 ? 2 : ((bottomPage - 1) as 0 | 1 | 2))}
              className="pointer-events-auto shrink-0 p-1.5 sm:p-2 rounded-full glass-pill transition-opacity opacity-100 hover:bg-white/10"
              aria-label="Previous sheet page"
            >
              <ChevronLeft className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
            </button>

            <div className="glass-sheet pointer-events-auto w-full rounded-3xl border border-border/60 shadow-2xl relative overflow-hidden backdrop-blur-2xl flex-1">
              {/* Page indicator dots */}
              <div className="flex justify-center gap-1.5 pt-3 pb-1">
                <button
                  type="button"
                  onClick={() => setBottomPage(0)}
                  className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 0 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`}
                />
                <button
                  type="button"
                  onClick={() => setBottomPage(1)}
                  className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 1 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`}
                />
                <button
                  type="button"
                  onClick={() => setBottomPage(2)}
                  className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 2 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`}
                />
              </div>

              {/* Sliding pages container */}
              <div className="relative">
                <div
                  className="flex transition-transform duration-400 ease-[cubic-bezier(0.32,0.72,0,1)]"
                  style={{ transform: `translateX(-${bottomPage * 100}%)` }}
                >
                  {/* PAGE 0: Timeline */}
                  <div id="tour-timeline" className="w-full flex-shrink-0 p-5">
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
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
                              Forecast
                            </span>
                            <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-primary/20 text-primary border border-primary/30">
                              {hour === 0 ? "Now" : `+${hour}h`}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="text-right font-mono">
                        <span className="block text-[10px] text-muted-foreground uppercase">
                          {dateText}
                        </span>
                        <span className="text-xl font-bold text-foreground">{timeText}</span>
                      </div>
                    </div>
                    <div className="relative mt-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={hour <= 0}
                          onClick={() => setHour(Math.max(0, hour - 1))}
                          className="text-[10px] px-2.5 py-1 rounded-lg bg-foreground/10 hover:bg-foreground/20 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:pointer-events-none transition-colors shrink-0 font-bold"
                          title="Previous forecast hour (-1h)"
                        >
                          -1h
                        </button>
                        <input
                          type="range"
                          min="0"
                          max="24"
                          step="1"
                          value={hour}
                          onChange={(e) => setHour(Number(e.target.value))}
                          className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                        />
                        <button
                          type="button"
                          disabled={hour >= 24}
                          onClick={() => setHour(Math.min(24, hour + 1))}
                          className="text-[10px] px-2.5 py-1 rounded-lg bg-foreground/10 hover:bg-foreground/20 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:pointer-events-none transition-colors shrink-0 font-bold"
                          title="Next forecast hour (+1h)"
                        >
                          +1h
                        </button>
                      </div>
                      <div className="mt-1 flex justify-between font-mono text-[9px] uppercase tracking-widest text-muted-foreground px-1">
                        <span>Now</span>
                        <span>+6h</span>
                        <span>+12h</span>
                        <span>+18h</span>
                        <span>+24h</span>
                      </div>
                    </div>
                  </div>

                  {/* PAGE 1: Camera Controls */}
                  <div className="w-full flex-shrink-0 p-5">
                    <div className="flex flex-col gap-4 w-full px-2">
                      {/* Pan Slider */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                          <span>Pan (Azimuth)</span>
                          <span className="text-foreground font-bold">{Math.round(azimuth)}°</span>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="360"
                          step="1"
                          value={Math.round(azimuth)}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setAzimuth(val);
                            globeRef.current?.setAzimuth(val);
                          }}
                          className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                        />
                      </div>

                      {/* Tilt Slider */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                          <span>Tilt</span>
                          <span className="text-foreground font-bold">{Math.round(tilt)}°</span>
                        </div>
                        <input
                          type="range"
                          min="-88"
                          max="-5"
                          step="1"
                          value={Math.round(tilt)}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setTilt(val);
                            globeRef.current?.setTilt(val);
                          }}
                          className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
                        />
                      </div>

                      {/* Zoom Slider */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
                          <span>Zoom (Altitude)</span>
                          <span className="text-foreground font-bold">{Math.round(altitude)}m</span>
                        </div>
                        <input
                          type="range"
                          min="300"
                          max="10000"
                          step="100"
                          value={Math.round(altitude)}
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

                  {/* PAGE 2: 3D Layers & Mutually Exclusive Heatmaps */}
                  <div
                    id="tour-layer-controls"
                    className="w-full flex-shrink-0 p-3 sm:p-5 flex flex-col justify-center gap-2.5 sm:gap-3 overflow-hidden"
                  >
                    <div className="flex flex-nowrap justify-between sm:justify-center items-center gap-1 sm:gap-2.5 w-full min-w-0 text-[10px] font-mono">
                      {/* Scalar Heatmap: Rain (mutually exclusive) */}
                      <button
                        type="button"
                        onClick={() => toggleLayer("rain")}
                        className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.rain ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                        title="Precipitation Radar Heatmap"
                      >
                        <CloudRain className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
                        <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
                          Rain
                        </span>
                      </button>

                      {/* Scalar Heatmap: Temp (mutually exclusive) */}
                      <button
                        type="button"
                        onClick={() => toggleLayer("temp")}
                        className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.temp ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                        title="Temperature Heatmap"
                      >
                        <Thermometer className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
                        <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
                          Temp
                        </span>
                      </button>

                      {/* Scalar Heatmap: Humidity (mutually exclusive) */}
                      <button
                        type="button"
                        onClick={() => toggleLayer("humidity")}
                        className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.humidity ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                        title="Relative Humidity Heatmap"
                      >
                        <Droplets className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
                        <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
                          Humid
                        </span>
                      </button>

                      {/* Clouds */}
                      <button
                        type="button"
                        onClick={() => toggleLayer("clouds")}
                        className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.clouds ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                        title="Volumetric Clouds & Sky Canopy"
                      >
                        <Cloud className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
                        <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
                          Clouds
                        </span>
                      </button>

                      {/* Wind */}
                      <button
                        type="button"
                        onClick={() => toggleLayer("wind")}
                        className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.wind ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                        title="Wind Streamline Vectors"
                      >
                        <Wind className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
                        <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
                          Wind
                        </span>
                      </button>

                      {/* Transparent Roads Overlay */}
                      <button
                        type="button"
                        onClick={() => toggleLayer("roads")}
                        className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.roads ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
                        title="Transparent Roads & Highway Overlay"
                      >
                        <Layers className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
                        <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
                          Roads
                        </span>
                      </button>
                    </div>

                    {/* Heatmap Intensity Slider - zero overflow with min-w-0 */}
                    {(layerToggles.rain || layerToggles.temp || layerToggles.humidity) && (
                      <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-foreground/5 border border-border/30 w-full min-w-0">
                        <span className="text-[9px] sm:text-[10px] text-muted-foreground uppercase font-mono tracking-wider whitespace-nowrap shrink-0">
                          <span className="hidden sm:inline">Heatmap </span>Opacity
                        </span>
                        <input
                          type="range"
                          min="0.1"
                          max="1.0"
                          step="0.05"
                          value={heatmapIntensity}
                          onChange={(e) => setHeatmapIntensity(Number(e.target.value))}
                          className="flex-1 min-w-0 accent-primary cursor-pointer h-1.5 rounded-lg bg-foreground/10"
                        />
                        <span className="text-foreground font-bold text-[9.5px] sm:text-[10px] font-mono min-w-[28px] sm:min-w-[32px] text-right shrink-0">
                          {Math.round(heatmapIntensity * 100)}%
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Right Navigation Arrow */}
            <button
              type="button"
              onClick={() => setBottomPage(bottomPage === 2 ? 0 : ((bottomPage + 1) as 0 | 1 | 2))}
              className="pointer-events-auto shrink-0 p-1.5 sm:p-2 rounded-full glass-pill transition-opacity opacity-100 hover:bg-white/10"
              aria-label="Next sheet page"
            >
              <ChevronRight className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
            </button>
          </div>

          {/* Bottom Dynamic Weather Ramps Legend with Explicit Values & Color Ranges */}
          <div className="pointer-events-auto rounded-2xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl px-4 py-2.5 text-foreground shadow-2xl max-w-full overflow-x-auto no-scrollbar shadow-[inset_0_1px_0_0_rgba(255,255,255,0.25)] flex flex-col gap-2 min-w-[300px] sm:min-w-[420px]">
            {layerToggles.temp && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[10px] sm:text-[11px] font-bold">
                  <span className="flex items-center gap-1.5 text-amber-300">
                    <Thermometer className="h-3.5 w-3.5 text-amber-400" /> Temperature Heatmap (°C)
                  </span>
                  <span className="text-[9px] text-muted-foreground uppercase tracking-widest font-normal">
                    Model Scale
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-gradient-to-r from-blue-900 via-cyan-400 via-emerald-400 via-yellow-400 to-red-500 border border-white/20 shadow-inner" />
                <div className="flex justify-between font-mono text-[9px] text-muted-foreground font-semibold px-0.5">
                  <span className="text-blue-300">&lt;0°C (Freezing)</span>
                  <span className="text-cyan-300">12°C (Cool)</span>
                  <span className="text-emerald-300">22°C (Mild)</span>
                  <span className="text-yellow-300">30°C (Warm)</span>
                  <span className="text-red-400">&gt;30°C (Hot)</span>
                </div>
              </div>
            )}

            {layerToggles.rain && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[10px] sm:text-[11px] font-bold">
                  <span className="flex items-center gap-1.5 text-blue-300">
                    <CloudRain className="h-3.5 w-3.5 text-blue-400" /> Rain Rate Heatmap (mm/h)
                  </span>
                  <span className="text-[9px] text-muted-foreground uppercase tracking-widest font-normal">
                    Precipitation
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-gradient-to-r from-sky-400 via-emerald-400 via-yellow-400 to-red-500 border border-white/20 shadow-inner" />
                <div className="flex justify-between font-mono text-[9px] text-muted-foreground font-semibold px-0.5">
                  <span className="text-sky-300">0.1 mm (Light)</span>
                  <span className="text-emerald-300">0.5 mm (Mod)</span>
                  <span className="text-yellow-300">2.0 mm (Heavy)</span>
                  <span className="text-red-400">&gt;6.0 mm/h (Downpour)</span>
                </div>
              </div>
            )}

            {layerToggles.humidity && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[10px] sm:text-[11px] font-bold">
                  <span className="flex items-center gap-1.5 text-cyan-300">
                    <Droplets className="h-3.5 w-3.5 text-cyan-400" /> Relative Humidity Heatmap
                    (RH)
                  </span>
                  <span className="text-[9px] text-muted-foreground uppercase tracking-widest font-normal">
                    Moisture
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-gradient-to-r from-amber-500 via-cyan-400 via-blue-600 to-purple-600 border border-white/20 shadow-inner" />
                <div className="flex justify-between font-mono text-[9px] text-muted-foreground font-semibold px-0.5">
                  <span className="text-amber-300">&lt;40% (Dry)</span>
                  <span className="text-cyan-300">60% (Mod)</span>
                  <span className="text-blue-300">80% (Moist)</span>
                  <span className="text-purple-300">100% (Saturated)</span>
                </div>
              </div>
            )}

            {layerToggles.wind && (
              <div className="flex flex-col gap-1 pt-1 border-t border-white/10">
                <div className="flex items-center justify-between font-mono text-[9.5px] sm:text-[10px]">
                  <span className="flex items-center gap-1.5 text-emerald-300 font-bold">
                    <Wind className="h-3 w-3 text-emerald-400" /> Wind Vectors (km/h)
                  </span>
                  <div className="flex items-center gap-2 text-[9px] font-mono font-semibold">
                    <span className="text-emerald-400">&lt;5 km/h</span>
                    <span className="text-sky-300">5-10</span>
                    <span className="text-yellow-300">10-15</span>
                    <span className="text-rose-400">&gt;15 km/h</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Settings Glass Modal Overlay */}
      <SettingsModal
        open={settingsOpen}
        onClose={handleCloseSettings}
        onStartTour={() => {
          handleCloseSettings();
          handleRunTour();
        }}
        forecastModel={forecastModel}
        onForecastModelChange={(model) => {
          setForecastModel(model);
          try {
            localStorage.setItem("nimbus_forecast_model", model);
          } catch {
            /* empty */
          }
        }}
      />
    </main>
  );
}
