import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  SlidersHorizontal,
  Camera,
  Clock,
  Cloud,
  CloudFog,
  CloudRain,
  Crosshair,
  Droplets,
  Moon,
  Navigation,
  Pause,
  Play,
  RotateCcw,
  Snowflake,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  Wind,
} from "lucide-react";
import WeatherGlobe, { type WeatherGlobeHandle } from "@/components/WeatherGlobe";
import { useIsMobile } from "@/hooks/use-mobile";
import { decodeVolumeGzip, type Volume } from "@/lib/volume";
import { surfaceFromVolume } from "@/lib/fields";
import { profileFromVolume } from "@/lib/profile-from-volume";
import { solarPosition } from "@/lib/sun";
import type { ProfileResponse } from "@/lib/api-types";
import type { LayerToggles, SceneData } from "@/components/globe/types";

export const Route = createFileRoute("/demo")({
  component: DemoScreen,
});

const DEFAULT_TOGGLES: LayerToggles = {
  clouds: true,
  rain: true,
  temp: false,
  humidity: false,
  wind: true,
  slice: false,
  roads: false,
};

const TIME_PRESETS = [
  { label: "Dawn", time: 390, desc: "06:30 · Morning dawn, low sun & soft gold cloud tops" },
  { label: "Noon", time: 735, desc: "12:15 · High midday sun, silver linings & deep shadows" },
  { label: "Golden", time: 1010, desc: "16:50 · Golden hour, warm amber rays & vibrant rainbow" },
  {
    label: "Sunset",
    time: 1045,
    desc: "17:25 · Red sunset, crimson forward scatter through clouds",
  },
  { label: "Dusk", time: 1085, desc: "18:05 · Civil twilight, blue hour horizon fade" },
  { label: "Night", time: 1380, desc: "23:00 · Deep night sky, internal lightning cloud flashes" },
];

/** Ground fog for the demo. `density` is the Cesium-style value WeatherGlobe takes (0.0002 clear,
 *  0.002 dense); the volume shader turns it into a ~200 m deep fog layer on the ground. "Forecast"
 *  leaves it to the data: fog forms where the 2 m humidity is 96 % or more. */
const FOG_PRESETS: { label: string; density: number | null; vis: string; desc: string }[] = [
  {
    label: "Forecast",
    density: null,
    vis: "from data",
    desc: "Fog only where the forecast air is saturated",
  },
  { label: "Mist", density: 0.0006, vis: "~2 km", desc: "Thin mist: the far ground fades" },
  { label: "Fog", density: 0.0012, vis: "~800 m", desc: "Radiation fog filling the low ground" },
  {
    label: "Dense",
    density: 0.002,
    vis: "~300 m",
    desc: "Thick fog bank; from above, a sea of fog",
  },
];

const PRECIP_PRESETS = [
  { label: "Drizzle", intensity: 0.35, rate: "1.5 mm/h", desc: "Fine misty rain, subtle curtains" },
  {
    label: "Moderate",
    intensity: 1.0,
    rate: "8.0 mm/h",
    desc: "Steady rain curtains & falling streaks",
  },
  {
    label: "Downpour",
    intensity: 1.8,
    rate: "25 mm/h",
    desc: "Thick precipitation shafts & rain mist",
  },
  {
    label: "Cloudburst",
    intensity: 2.8,
    rate: "60 mm/h",
    desc: "Torrential storm shafts, low visibility",
  },
];

function DemoScreen() {
  const globeRef = useRef<WeatherGlobeHandle>(null);
  const [loading, setLoading] = useState(true);
  // Phones: the controls are a bottom sheet, folded away by default so the scene shows.
  const isMobile = useIsMobile();
  const [controlsOpen, setControlsOpen] = useState(false);
  const showControls = !isMobile || controlsOpen;
  const [error, setError] = useState<string | null>(null);
  const [volume, setVolume] = useState<Volume | null>(null);
  const [fixtureType, setFixtureType] = useState<"gfs" | "wrf">("wrf");

  // Center coordinate: default to WRF peak convective storm cell (28.686°N, 78.410°E)
  const [location, setLocation] = useState({ lat: 28.686, lon: 78.41 });

  // Time-of-Day interactive state (in local minutes 0..1439; default 1010 = 16:50 Golden Hour)
  const [timeOfDayMinutes, setTimeOfDayMinutes] = useState(1010);
  const [isTimelapse, setIsTimelapse] = useState(false);
  const [timelapseSpeed, setTimelapseSpeed] = useState(3); // +3 minutes per tick

  // Precipitation interactive state
  const [precipActive, setPrecipActive] = useState(true);
  const [precipIntensity, setPrecipIntensity] = useState(1.2);
  const [isSnow, setIsSnow] = useState(false);
  const [fogDensity, setFogDensity] = useState<number | null>(0.0012);

  // Lightning & Rainbow interactive state
  const [lightningActive, setLightningActive] = useState(true);
  const [stormScore, setStormScore] = useState(85);
  const [rainbowActive, setRainbowActive] = useState(true);
  const [exaggeration, setExaggeration] = useState(1);
  const [layerToggles, setLayerToggles] = useState<LayerToggles>(DEFAULT_TOGGLES);

  const fxParam =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("fx") || "new"
      : "new";

  // Calculate synthetic UTC Date for 2026-11-15 matching Delhi's local IST (UTC+5:30 = +330 min)
  const demoTime = useMemo(() => {
    const utcMinutes = timeOfDayMinutes - 330;
    const d = new Date("2026-11-15T00:00:00Z");
    d.setUTCMinutes(utcMinutes);
    return d;
  }, [timeOfDayMinutes]);

  // Compute live solar position (elevation, azimuth, antisolar) from exact NOAA algorithm
  const sunPos = useMemo(() => {
    return solarPosition(location.lat, location.lon, demoTime);
  }, [location.lat, location.lon, demoTime]);

  // Handle timelapse playback
  useEffect(() => {
    if (!isTimelapse) return;
    const interval = setInterval(() => {
      setTimeOfDayMinutes((prev) => (prev + timelapseSpeed) % 1440);
    }, 50);
    return () => clearInterval(interval);
  }, [isTimelapse, timelapseSpeed]);

  // Load selected volume fixture
  useEffect(() => {
    let cancelled = false;
    async function loadVolume() {
      setLoading(true);
      setError(null);
      try {
        // Gzipped volumes, named .nvolz rather than .nvol.gz: the Android build unpacks .gz
        // assets and drops the extension, so a .gz path would not exist in the app.
        const file = fixtureType === "gfs" ? "/fixtures/gfs_f004.nvolz" : "/fixtures/wrf_03z.nvolz";
        const res = await fetch(file);
        if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to load ${file}`);
        const buf = await res.arrayBuffer();
        const decoded = await decodeVolumeGzip(buf);
        if (!cancelled) {
          setVolume(decoded);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    }
    loadVolume();
    return () => {
      cancelled = true;
    };
  }, [fixtureType]);

  const sceneData = useMemo<SceneData>(() => {
    if (!volume) return { volume: null, surface: null };
    return {
      volume,
      surface: surfaceFromVolume(volume),
    };
  }, [volume]);

  // Build a synthetic profile response driving the pin and scores
  const profile = useMemo<ProfileResponse | null>(() => {
    if (!volume) return null;
    const base = profileFromVolume(volume, location, fixtureType);
    const rainMmh = precipActive ? Math.round(precipIntensity * 12 * 10) / 10 : 0;
    return {
      ...base,
      pod: {
        ...base.pod,
        lightning: {
          pod: stormScore,
          level: stormScore >= 75 ? "Severe" : stormScore >= 50 ? "High" : "Moderate",
          cape_jkg: 1850,
          precip_mmh: rainMmh,
          clouds_pct: 88,
        },
        rainbow: {
          pod: precipActive && sunPos.elevation > 0 && sunPos.elevation <= 42 ? 80 : 0,
          level: precipActive && sunPos.elevation > 0 && sunPos.elevation <= 42 ? "High" : "Low",
          sun_elevation_deg: Math.round(sunPos.elevation * 10) / 10,
          sun_azimuth_deg: Math.round(sunPos.azimuth),
          antisolar_azimuth_deg: Math.round(sunPos.antisolarAzimuth),
          direction_label: `${Math.round(sunPos.antisolarAzimuth)}° (Antisolar)`,
        },
      },
    };
  }, [volume, location, fixtureType, stormScore, sunPos, precipActive, precipIntensity]);

  const setCameraPreset = (altitude: number, pitch: number, heading = 20) => {
    if (!globeRef.current) return;
    globeRef.current.setAltitude(altitude);
    globeRef.current.setTilt(pitch);
    globeRef.current.setAzimuth(heading);
  };

  const lookAtSun = () => {
    if (!globeRef.current) return;
    globeRef.current.setAltitude(4000);
    globeRef.current.setTilt(Math.max(-40, Math.min(-5, -sunPos.elevation - 5)));
    globeRef.current.setAzimuth(sunPos.azimuth);
  };

  const lookAtRainbow = () => {
    if (!globeRef.current) return;
    globeRef.current.setAltitude(4000);
    globeRef.current.setTilt(-12);
    globeRef.current.setAzimuth(sunPos.antisolarAzimuth);
  };

  const flyToRealStormCell = () => {
    if (fixtureType !== "wrf") setFixtureType("wrf");
    // Peak rainfall coordinate in WRF simulation
    setLocation({ lat: 28.686, lon: 78.41 });
    if (globeRef.current) {
      globeRef.current.setAltitude(3800);
      globeRef.current.setTilt(-18);
      globeRef.current.setAzimuth(250);
    }
  };

  const lookAtRainShaft = () => {
    if (!globeRef.current) return;
    globeRef.current.setAltitude(1400);
    globeRef.current.setTilt(-12);
    globeRef.current.setAzimuth(240);
  };

  const viewRainShaftScenic = () => {
    if (!globeRef.current) return;
    globeRef.current.setAltitude(9500);
    globeRef.current.setTilt(-28);
    globeRef.current.setAzimuth(210);
  };

  const switchFx = (mode: string) => {
    const params = new URLSearchParams(window.location.search);
    if (mode === "new") params.delete("fx");
    else params.set("fx", mode);
    const qs = params.toString();
    window.location.search = qs ? `?${qs}` : "";
  };

  const formatTime = (mins: number) => {
    const h = Math.floor(mins / 60) % 24;
    const m = Math.floor(mins % 60);
    return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
  };

  const getSunPhaseBadge = (elevation: number) => {
    if (elevation > 12) {
      return {
        label: "Midday Daylight",
        icon: Sun,
        color: "text-amber-300",
        bg: "bg-amber-500/20",
        border: "border-amber-500/40",
      };
    }
    if (elevation > 2) {
      return {
        label: "Golden Hour (Rainbow Peak)",
        icon: Sunrise,
        color: "text-orange-300",
        bg: "bg-orange-500/20",
        border: "border-orange-500/40",
      };
    }
    if (elevation > -3) {
      return {
        label: "Sunset / Crimson Reddening",
        icon: Sunset,
        color: "text-rose-400",
        bg: "bg-rose-500/20",
        border: "border-rose-500/40",
      };
    }
    if (elevation > -12) {
      return {
        label: "Civil Twilight (Blue Hour)",
        icon: Moon,
        color: "text-indigo-300",
        bg: "bg-indigo-500/20",
        border: "border-indigo-500/40",
      };
    }
    return {
      label: "Night Sky (Lightning Cloud Glow)",
      icon: Moon,
      color: "text-cyan-300",
      bg: "bg-blue-950/60",
      border: "border-cyan-500/40",
    };
  };

  const phase = getSunPhaseBadge(sunPos.elevation);
  const PhaseIcon = phase.icon;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-950 text-white font-sans">
      {/* 3D Globe Canvas */}
      {volume && (
        <WeatherGlobe
          ref={globeRef}
          currentTime={demoTime}
          entry={location}
          data={sceneData}
          pointWeather={profile}
          layerToggles={layerToggles}
          exaggeration={exaggeration}
          forceLightning={lightningActive}
          forceRainbow={rainbowActive}
          precipIntensity={precipActive && layerToggles.rain ? precipIntensity : 0}
          isSnow={isSnow}
          fogDensity={fogDensity}
          onFeature={() => {}}
          onLocation={setLocation}
        />
      )}

      {/* Loading Overlay */}
      {loading && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/80 backdrop-blur-md">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent mb-4" />
          <h2 className="text-lg font-bold">Loading 3D Weather Scene...</h2>
          <p className="text-sm text-white/60 font-mono mt-1">
            Decoding volumetric atmosphere ({fixtureType.toUpperCase()})
          </p>
        </div>
      )}

      {/* Error Overlay */}
      {error && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/90 p-6">
          <div className="glass-sheet max-w-md p-6 rounded-2xl border border-red-500/30 text-center">
            <h2 className="text-lg font-bold text-red-400 mb-2">Failed to load Volume</h2>
            <p className="text-xs text-white/70 font-mono mb-4">{error}</p>
            <button
              onClick={() => window.location.reload()}
              className="glass-pill px-4 py-2 text-xs font-bold text-white hover:text-primary"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Top Header */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-wrap items-start justify-between gap-2 p-3 sm:gap-3 sm:p-6">
        <div className="glass-pill pointer-events-auto flex items-center gap-2 px-3 py-2 shadow-2xl sm:gap-3 sm:px-4 sm:py-2.5">
          <Link
            to="/"
            className="text-white/70 hover:text-white transition-colors flex items-center gap-1.5 text-xs font-mono font-medium"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Map</span>
          </Link>
          <div className="h-4 w-px bg-white/20" />
          <div>
            <div className="flex items-center gap-2">
              <span className="hidden text-yellow-400 font-bold sm:inline">⚡</span>
              <span className="hidden text-pink-400 font-bold sm:inline">🌈</span>
              <span className="hidden text-blue-400 font-bold sm:inline">🌧️</span>
              <h1 className="whitespace-nowrap text-sm font-bold tracking-wide">
                <span className="sm:hidden">3D FX Demo</span>
                <span className="hidden sm:inline">3D Weather FX & Sun Engine</span>
              </h1>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-primary/20 text-primary border border-primary/40 font-bold uppercase">
                {fxParam}
              </span>
            </div>
            <p className="hidden text-[10px] text-white/60 font-mono sm:block">
              {fixtureType.toUpperCase()} Volume · Raymarched Post-Process & Atmosphere
            </p>
          </div>
        </div>

        {/* Quick Style Switcher & Fixture Selector */}
        <div className="pointer-events-auto flex items-center gap-2">
          <div className="glass-pill px-2 py-1 flex items-center gap-1 text-[11px] font-mono">
            <span className="hidden text-white/50 text-[10px] px-1 sm:inline">Style:</span>
            <button
              onClick={() => switchFx("new")}
              className={`px-2 py-1 rounded-md transition-colors ${
                fxParam === "new"
                  ? "bg-primary text-primary-foreground font-bold"
                  : "text-white/70 hover:text-white"
              }`}
              title="O5 Raymarched Optical Rainbow + Volumetric Cloud Lightning Glow"
            >
              New (O5)
            </button>
            <button
              onClick={() => switchFx("classic")}
              className={`px-2 py-1 rounded-md transition-colors ${
                fxParam === "classic"
                  ? "bg-primary text-primary-foreground font-bold"
                  : "text-white/70 hover:text-white"
              }`}
              title="c49b061 Baseline Rendering"
            >
              Classic
            </button>
            <button
              onClick={() => switchFx("rewrite")}
              className={`px-2 py-1 rounded-md transition-colors ${
                fxParam === "rewrite"
                  ? "bg-primary text-primary-foreground font-bold"
                  : "text-white/70 hover:text-white"
              }`}
              title="S10 Physically Sized Arc Mesh"
            >
              Rewrite
            </button>
          </div>

          <div className="glass-pill px-2 py-1 flex items-center gap-1 text-[11px] font-mono">
            <span className="hidden text-white/50 text-[10px] px-1 sm:inline">Data:</span>
            <button
              onClick={() => setFixtureType("gfs")}
              className={`px-2 py-1 rounded-md transition-colors ${
                fixtureType === "gfs"
                  ? "bg-white/20 text-white font-bold"
                  : "text-white/60 hover:text-white"
              }`}
            >
              GFS
            </button>
            <button
              onClick={() => setFixtureType("wrf")}
              className={`px-2 py-1 rounded-md transition-colors ${
                fixtureType === "wrf"
                  ? "bg-white/20 text-white font-bold"
                  : "text-white/60 hover:text-white"
              }`}
            >
              WRF
            </button>
          </div>
        </div>
      </header>

      {/* Phones: a button to open the controls sheet */}
      {isMobile && !controlsOpen && (
        <button
          type="button"
          onClick={() => setControlsOpen(true)}
          className="glass-pill pointer-events-auto absolute bottom-12 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 px-4 py-2.5 font-mono text-xs font-bold text-white shadow-2xl"
        >
          <SlidersHorizontal className="h-4 w-4 text-primary" />
          Effect controls
        </button>
      )}

      {/* Controls: a column on the left on wide screens, a bottom sheet on phones */}
      {showControls && (
        <div
          className={
            isMobile
              ? "pointer-events-auto absolute inset-x-3 bottom-3 z-20 flex max-h-[58dvh] flex-col gap-3 overflow-y-auto overscroll-contain"
              : "pointer-events-auto absolute left-4 top-20 bottom-4 z-20 w-88 max-w-[calc(100vw-2rem)] flex flex-col gap-3 overflow-y-auto pr-1"
          }
        >
          {isMobile && (
            <button
              type="button"
              onClick={() => setControlsOpen(false)}
              className="glass-pill sticky top-0 z-10 flex shrink-0 items-center justify-center gap-2 py-2 font-mono text-xs font-bold text-white"
            >
              <ChevronDown className="h-4 w-4" />
              Hide controls
            </button>
          )}
          {/* Real Precipitation Card */}
          <div className="glass-sheet p-4 rounded-2xl border border-blue-500/30 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                {isSnow ? (
                  <Snowflake className="h-4 w-4 text-cyan-300" />
                ) : (
                  <CloudRain className="h-4 w-4 text-blue-400" />
                )}
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-blue-300">
                    Real Precipitation Effect
                  </h3>
                  <p className="text-[10px] text-white/60 font-mono">
                    3D rain curtains, falling streaks & mist
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => {
                    const next = !precipActive;
                    setPrecipActive(next);
                    setLayerToggles((t: LayerToggles) => ({ ...t, rain: next }));
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-mono font-bold border transition-colors ${
                    precipActive
                      ? "bg-blue-500/30 border-blue-400 text-blue-200"
                      : "bg-white/5 border-white/20 text-white/50 hover:bg-white/10"
                  }`}
                >
                  {precipActive ? "ACTIVE" : "OFF"}
                </button>
              </div>
            </div>

            {precipActive && (
              <div className="space-y-3 pt-1 border-t border-white/10">
                {/* Liquid Rain vs Snow Toggle */}
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] font-mono text-white/80">Type:</span>
                  <div className="glass-pill px-1 py-0.5 flex items-center gap-1 text-[10px] font-mono">
                    <button
                      onClick={() => setIsSnow(false)}
                      className={`px-2 py-0.5 rounded transition-colors flex items-center gap-1 ${
                        !isSnow
                          ? "bg-blue-500/40 text-blue-200 font-bold"
                          : "text-white/60 hover:text-white"
                      }`}
                    >
                      <Droplets className="h-3 w-3" />
                      <span>Liquid Rain</span>
                    </button>
                    <button
                      onClick={() => setIsSnow(true)}
                      className={`px-2 py-0.5 rounded transition-colors flex items-center gap-1 ${
                        isSnow
                          ? "bg-cyan-500/40 text-cyan-200 font-bold"
                          : "text-white/60 hover:text-white"
                      }`}
                    >
                      <Snowflake className="h-3 w-3" />
                      <span>Snow Flurry</span>
                    </button>
                  </div>
                </div>

                {/* Rain Intensity Slider */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] font-mono text-white/80">
                    <span>Precipitation Intensity</span>
                    <span className="font-bold text-blue-300">
                      {precipIntensity.toFixed(2)}× ({Math.round(precipIntensity * 12)} mm/h)
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0.2"
                    max="3.0"
                    step="0.05"
                    value={precipIntensity}
                    onChange={(e) => setPrecipIntensity(Number(e.target.value))}
                    className="w-full accent-blue-400 h-1.5 bg-gradient-to-r from-blue-900 via-blue-500 to-cyan-300 rounded-lg cursor-pointer"
                  />
                </div>

                {/* Presets Grid */}
                <div className="grid grid-cols-4 gap-1">
                  {PRECIP_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      onClick={() => setPrecipIntensity(p.intensity)}
                      className={`px-1.5 py-1 rounded-md text-[9px] font-mono border transition-all text-center ${
                        Math.abs(precipIntensity - p.intensity) < 0.2
                          ? "bg-blue-500/30 border-blue-400 text-blue-200 font-bold"
                          : "bg-white/5 border-white/10 text-white/70 hover:bg-white/10 hover:text-white"
                      }`}
                      title={p.desc}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {/* Quick Fly & Targeting Buttons */}
                <div className="space-y-1.5 pt-1">
                  <button
                    onClick={flyToRealStormCell}
                    className="w-full px-2.5 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-blue-500/20 hover:bg-blue-500/30 text-blue-200 border border-blue-400/40 transition-colors flex items-center justify-center gap-1.5 shadow-md"
                    title="Switches to WRF simulation and targets peak convective rainfall cell (28.69°N, 78.41°E)"
                  >
                    <Crosshair className="h-3.5 w-3.5 text-blue-300 shrink-0" />
                    <span>Fly to Real WRF Storm Cell (78.41°E)</span>
                  </button>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={lookAtRainShaft}
                      className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-white/10 hover:bg-white/15 text-white/90 border border-white/15 transition-colors flex items-center justify-center gap-1"
                      title="Move camera low under cloud base looking into the falling rain shaft"
                    >
                      <Navigation className="h-3 w-3 text-cyan-300" />
                      <span>Under Rain Curtain</span>
                    </button>
                    <button
                      onClick={viewRainShaftScenic}
                      className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-white/10 hover:bg-white/15 text-white/90 border border-white/15 transition-colors flex items-center justify-center gap-1"
                      title="Pull camera back to distance to view the entire vertical rain shaft connecting cloud to terrain"
                    >
                      <Camera className="h-3 w-3 text-cyan-300" />
                      <span>Shaft from Outside</span>
                    </button>
                  </div>
                </div>

                {/* Rain Physics Telemetry */}
                <div className="p-2 rounded-lg bg-blue-950/40 border border-blue-500/20 text-[10px] font-mono space-y-1 text-blue-200/90">
                  <div className="flex justify-between">
                    <span>3D Volumetric Curtains:</span>
                    <span className="font-bold text-white">Active (Downward Drift)</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Falling Drops / Streaks:</span>
                    <span className="font-bold text-white">
                      {isSnow ? "Snowflakes (Fluttering)" : "Slanted Rain Streaks"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Fall Speed:</span>
                    <span className="font-bold text-cyan-300">
                      {isSnow ? "~1.1 m/s (Snow)" : "~7.4 m/s (Rain Terminal)"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Rainbow Coupling:</span>
                    <span className="font-bold text-pink-300">
                      {sunPos.elevation > 0 && sunPos.elevation <= 42
                        ? "Active in Rain"
                        : "Sub-Horizon"}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Ground Fog Card */}
          <div className="glass-sheet p-4 rounded-2xl border border-slate-300/30 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center gap-2 mb-2">
              <CloudFog className="h-4 w-4 text-slate-200" />
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Ground Fog
                </h3>
                <p className="text-[10px] text-white/60 font-mono">
                  ~200 m deep layer on the terrain, uneven top
                </p>
              </div>
            </div>
            <div className="space-y-2 pt-2 border-t border-white/10">
              <div className="grid grid-cols-4 gap-1">
                {FOG_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => setFogDensity(p.density)}
                    className={`px-1.5 py-1 rounded-md text-[9px] font-mono border transition-all text-center ${
                      fogDensity === p.density
                        ? "bg-slate-300/25 border-slate-200 text-white font-bold"
                        : "bg-white/5 border-white/10 text-white/70 hover:bg-white/10 hover:text-white"
                    }`}
                    title={p.desc}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="flex justify-between text-[10px] font-mono text-white/70">
                <span>Visibility in the fog:</span>
                <span className="font-bold text-white">
                  {FOG_PRESETS.find((p) => p.density === fogDensity)?.vis ?? "–"}
                </span>
              </div>
            </div>
          </div>

          {/* Sun & Atmospheric Engine Card (Time of Day) */}
          <div className="glass-sheet p-4 rounded-2xl border border-amber-500/30 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Sun className="h-4 w-4 text-amber-400" />
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-300">
                    Sun & Atmosphere Engine
                  </h3>
                  <p className="text-[10px] text-white/60 font-mono">
                    Raymarched scattering, Mie silver lining & sky
                  </p>
                </div>
              </div>
              <div className="text-right">
                <span className="text-sm font-mono font-bold text-amber-300">
                  {formatTime(timeOfDayMinutes)}
                </span>
                <span className="text-[10px] font-mono text-white/50 ml-1">IST</span>
              </div>
            </div>

            {/* Phase status badge */}
            <div
              className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-xs font-mono mb-3 ${phase.bg} ${phase.border} ${phase.color}`}
            >
              <div className="flex items-center gap-1.5">
                <PhaseIcon className="h-3.5 w-3.5 shrink-0" />
                <span className="font-bold">{phase.label}</span>
              </div>
              <span className="text-[11px] font-bold">
                {sunPos.elevation > 0
                  ? `+${sunPos.elevation.toFixed(1)}°`
                  : `${sunPos.elevation.toFixed(1)}°`}
              </span>
            </div>

            {/* 24-hour Slider */}
            <div className="space-y-1.5 mb-3">
              <div className="flex justify-between text-[11px] font-mono text-white/80">
                <span className="flex items-center gap-1">
                  <Clock className="h-3 w-3 text-white/50" />
                  Time of Day (24h)
                </span>
                <span className="text-[10px] text-white/50">Scrub to rotate sun</span>
              </div>
              <input
                type="range"
                min="0"
                max="1439"
                step="5"
                value={timeOfDayMinutes}
                onChange={(e) => setTimeOfDayMinutes(Number(e.target.value))}
                className="w-full accent-amber-400 h-2 bg-gradient-to-r from-blue-950 via-amber-600 via-yellow-200 via-rose-600 to-blue-950 rounded-lg cursor-pointer"
              />
              <div className="flex justify-between text-[9px] font-mono text-white/40">
                <span>00:00</span>
                <span>06:00 Dawn</span>
                <span>12:00 Noon</span>
                <span>18:00 Dusk</span>
                <span>23:59</span>
              </div>
            </div>

            {/* Presets Grid */}
            <div className="grid grid-cols-3 gap-1.5 mb-3">
              {TIME_PRESETS.map((p) => (
                <button
                  key={p.label}
                  onClick={() => setTimeOfDayMinutes(p.time)}
                  className={`px-2 py-1 rounded-md text-[10px] font-mono border transition-all ${
                    Math.abs(timeOfDayMinutes - p.time) < 20
                      ? "bg-amber-500/30 border-amber-400 text-amber-200 font-bold shadow-md"
                      : "bg-white/5 border-white/10 text-white/70 hover:bg-white/10 hover:text-white"
                  }`}
                  title={p.desc}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Timelapse Controls */}
            <div className="flex items-center justify-between p-2 rounded-xl bg-white/5 border border-white/10 mb-3">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsTimelapse(!isTimelapse)}
                  className={`p-1.5 rounded-lg border text-xs font-mono font-bold flex items-center gap-1.5 transition-colors ${
                    isTimelapse
                      ? "bg-amber-500/30 border-amber-400 text-amber-200"
                      : "bg-white/10 border-white/20 text-white/70 hover:bg-white/15"
                  }`}
                >
                  {isTimelapse ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>{isTimelapse ? "PAUSE" : "PLAY TIMELAPSE"}</span>
                </button>
              </div>
              <div className="flex items-center gap-1 text-[10px] font-mono">
                <span className="text-white/40 text-[9px]">SPEED:</span>
                {[1, 3, 8].map((s) => (
                  <button
                    key={s}
                    onClick={() => setTimelapseSpeed(s)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                      timelapseSpeed === s
                        ? "bg-amber-400/30 text-amber-300 font-bold"
                        : "text-white/40 hover:text-white"
                    }`}
                  >
                    {s}×
                  </button>
                ))}
              </div>
            </div>

            {/* Look At Sun / Rainbow quick buttons */}
            <div className="grid grid-cols-2 gap-1.5 mb-2.5">
              <button
                onClick={lookAtSun}
                className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/30 transition-colors flex items-center justify-center gap-1"
                title="Point camera directly toward the sun to view Mie forward scattering and silver lining"
              >
                <Sun className="h-3 w-3" />
                <span>Look at Sun</span>
              </button>
              <button
                onClick={lookAtRainbow}
                className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-pink-500/15 hover:bg-pink-500/25 text-pink-200 border border-pink-500/30 transition-colors flex items-center justify-center gap-1"
                title="Point camera antisolar (opposite sun) to view the optical rainbow arch"
              >
                <span>🌈</span>
                <span>Look at Rainbow</span>
              </button>
            </div>

            {/* Physics Telemetry */}
            <div className="p-2 rounded-lg bg-black/40 border border-white/10 text-[10px] font-mono space-y-1 text-white/70">
              <div className="flex justify-between">
                <span>Solar Elevation:</span>
                <span className="font-bold text-white">
                  {sunPos.elevation > 0
                    ? `+${sunPos.elevation.toFixed(1)}°`
                    : `${sunPos.elevation.toFixed(1)}°`}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Solar Azimuth:</span>
                <span className="font-bold text-white">{Math.round(sunPos.azimuth)}°</span>
              </div>
              <div className="flex justify-between">
                <span>Antisolar Azimuth:</span>
                <span className="font-bold text-pink-300">
                  {Math.round(sunPos.antisolarAzimuth)}°
                </span>
              </div>
              <div className="flex justify-between">
                <span>Forward Scatter (Mie):</span>
                <span className="font-bold text-amber-300">
                  {sunPos.elevation > -5 ? "Active (g1=0.85 silver lining)" : "Off (Night ambient)"}
                </span>
              </div>
            </div>
          </div>

          {/* Rainbow Card */}
          <div className="glass-sheet p-4 rounded-2xl border border-pink-500/20 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="text-pink-400 text-lg">🌈</span>
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-pink-300">
                    Rainbow Arch
                  </h3>
                  <p className="text-[10px] text-white/60 font-mono">
                    Optical 180° semicircle standing on ground
                  </p>
                </div>
              </div>
              <button
                onClick={() => setRainbowActive(!rainbowActive)}
                className={`px-3 py-1 rounded-lg text-xs font-mono font-bold border transition-colors ${
                  rainbowActive
                    ? "bg-pink-500/30 border-pink-400 text-pink-200"
                    : "bg-white/5 border-white/20 text-white/50 hover:bg-white/10"
                }`}
              >
                {rainbowActive ? "ACTIVE" : "OFF"}
              </button>
            </div>

            {rainbowActive && (
              <div className="space-y-2 pt-2 border-t border-white/10">
                <div className="p-2 rounded-lg bg-pink-500/10 border border-pink-500/20 text-[10px] font-mono text-pink-200/90 space-y-1">
                  <div className="flex justify-between">
                    <span>Sun Visibility:</span>
                    <span className="font-bold">
                      {sunPos.elevation > 0 && sunPos.elevation <= 42
                        ? "Ideal (0° < Elev ≤ 42°)"
                        : sunPos.elevation > 42
                          ? "Sun too high (Bow below ground)"
                          : "Night (Sun below horizon)"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Geometry:</span>
                    <span className="font-bold">180° Semicircle (Horizon Cut)</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Primary / Secondary:</span>
                    <span className="font-bold">42° / 51° (Reversed Spectrum)</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Alexander's Dark Band:</span>
                    <span className="font-bold text-pink-300">Active (42°–50°)</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Cloud Occlusion:</span>
                    <span className="font-bold">Transmittance scaled by cloud OD</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Lightning Card */}
          <div className="glass-sheet p-4 rounded-2xl border border-yellow-500/20 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="text-yellow-400 text-lg">⚡</span>
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-yellow-300">
                    Lightning Storm
                  </h3>
                  <p className="text-[10px] text-white/60 font-mono">
                    Jagged bolts & internal cloud glow
                  </p>
                </div>
              </div>
              <button
                onClick={() => setLightningActive(!lightningActive)}
                className={`px-3 py-1 rounded-lg text-xs font-mono font-bold border transition-colors ${
                  lightningActive
                    ? "bg-yellow-500/30 border-yellow-400 text-yellow-200"
                    : "bg-white/5 border-white/20 text-white/50 hover:bg-white/10"
                }`}
              >
                {lightningActive ? "ACTIVE" : "OFF"}
              </button>
            </div>

            {lightningActive && (
              <div className="space-y-3 pt-2 border-t border-white/10">
                <div>
                  <div className="flex justify-between text-[11px] font-mono text-white/80 mb-1">
                    <span>Storm Score (PoD)</span>
                    <span className="font-bold text-yellow-300">{stormScore}%</span>
                  </div>
                  <input
                    type="range"
                    min="40"
                    max="100"
                    step="1"
                    value={stormScore}
                    onChange={(e) => setStormScore(Number(e.target.value))}
                    className="w-full accent-yellow-400 h-1.5 bg-white/20 rounded-lg cursor-pointer"
                  />
                  <div className="flex justify-between text-[9px] font-mono text-white/40 mt-0.5">
                    <span>40% (minimal)</span>
                    <span>75% (severe)</span>
                    <span>100%</span>
                  </div>
                </div>

                <div className="p-2 rounded-lg bg-yellow-500/10 border border-yellow-500/20 text-[10px] font-mono text-yellow-200/90 space-y-1">
                  <div className="flex justify-between">
                    <span>Stroke Count:</span>
                    <span className="font-bold">
                      {Math.round(6 + (Math.max(40, Math.min(100, stormScore)) - 40) * (14 / 40))}{" "}
                      strokes
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Flash Rate:</span>
                    <span className="font-bold">
                      every{" "}
                      {(3.5 - 2.5 * Math.max(0, Math.min(1, (stormScore - 40) / 60))).toFixed(1)}s
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Cloud Illumination:</span>
                    <span className="font-bold text-yellow-300">
                      Point lights active inside volume
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Camera & Scene Controls */}
          <div className="glass-sheet p-4 rounded-2xl border border-white/10 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center gap-2 mb-3">
              <Camera className="h-4 w-4 text-cyan-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                Camera & Scene
              </h3>
            </div>

            <div className="grid grid-cols-3 gap-1.5 mb-3">
              <button
                onClick={() => setCameraPreset(800, -12, 120)}
                className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-white/10 hover:bg-white/20 text-white border border-white/15 transition-colors text-center"
              >
                Ground View
              </button>
              <button
                onClick={() => setCameraPreset(6200, -25, 20)}
                className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-white/10 hover:bg-white/20 text-white border border-white/15 transition-colors text-center"
              >
                Scenic Orbit
              </button>
              <button
                onClick={() => setCameraPreset(35000, -50, 0)}
                className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold bg-white/10 hover:bg-white/20 text-white border border-white/15 transition-colors text-center"
              >
                High Angle
              </button>
            </div>

            <div className="space-y-2 pt-2 border-t border-white/10">
              <div>
                <div className="flex justify-between text-[11px] font-mono text-white/80 mb-1">
                  <span>Vertical Exaggeration</span>
                  <span className="font-bold text-cyan-300">{exaggeration}×</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="10"
                  step="1"
                  value={exaggeration}
                  onChange={(e) => setExaggeration(Number(e.target.value))}
                  className="w-full accent-cyan-400 h-1.5 bg-white/20 rounded-lg cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] font-mono text-white/80">Atmospheric Layers:</span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() =>
                      setLayerToggles((t: LayerToggles) => ({ ...t, clouds: !t.clouds }))
                    }
                    className={`p-1.5 rounded-lg border text-[11px] transition-colors ${
                      layerToggles.clouds
                        ? "bg-primary/30 border-primary text-primary"
                        : "bg-white/5 border-white/10 text-white/40"
                    }`}
                    title="Toggle Clouds"
                  >
                    <Cloud className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => {
                      const next = !layerToggles.rain;
                      setLayerToggles((t: LayerToggles) => ({ ...t, rain: next }));
                      setPrecipActive(next);
                    }}
                    className={`p-1.5 rounded-lg border text-[11px] transition-colors ${
                      layerToggles.rain
                        ? "bg-primary/30 border-primary text-primary"
                        : "bg-white/5 border-white/10 text-white/40"
                    }`}
                    title="Toggle Rain"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => setLayerToggles((t: LayerToggles) => ({ ...t, wind: !t.wind }))}
                    className={`p-1.5 rounded-lg border text-[11px] transition-colors ${
                      layerToggles.wind
                        ? "bg-primary/30 border-primary text-primary"
                        : "bg-white/5 border-white/10 text-white/40"
                    }`}
                    title="Toggle Wind Arrows"
                  >
                    <Wind className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
