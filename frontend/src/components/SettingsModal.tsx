import { useState, useEffect, useCallback } from "react";
import { Link } from "@tanstack/react-router";
import {
  Compass,
  X,
  Radio,
  Globe,
  Sparkles,
  Play,
  Heart,
  Shield,
  CheckCircle2,
  XCircle,
  Loader2,
  RefreshCw,
  Activity,
  ChevronRight,
  Wind,
  Zap,
} from "lucide-react";
import { SkyAlertsCard } from "@/components/SkyAlertsCard";
import { syncAlerts } from "@/lib/sky-alerts";
import { getApiBaseUrl, setApiBaseUrl, resetApiBaseUrl } from "@/lib/config";

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onStartTour?: () => void;
  /** Opens the WRF panel (run and view downscaling) on the main screen. */
  onOpenWrf?: (tab?: "daily" | "new" | "jobs" | "status") => void;
  forecastModel?: string;
  onForecastModelChange?: (model: string) => void;
  /** The point in view on the main screen, offered as the place for sky alerts. */
  onEditPlace?: (index?: number) => void;
}

export function SettingsModal({
  open,
  onClose,
  onStartTour,
  onOpenWrf,
  forecastModel = "auto",
  onForecastModelChange,
  onEditPlace,
}: SettingsModalProps) {
  const [apiUrl, setApiUrlState] = useState(getApiBaseUrl());
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [modelPref, setModelPref] = useState<string>(() => {
    try {
      return localStorage.getItem("nimbus_forecast_model") || forecastModel;
    } catch {
      return forecastModel;
    }
  });
  const [unitPref, setUnitPref] = useState<"metric" | "imperial">(() => {
    try {
      return (localStorage.getItem("nimbus_unit_pref") as "metric" | "imperial") || "metric";
    } catch {
      return "metric";
    }
  });

  useEffect(() => {
    setModelPref(forecastModel);
  }, [forecastModel]);

  type HealthState = {
    status: "idle" | "checking" | "healthy" | "error";
    latencyMs?: number;
    statusCode?: number;
    message?: string;
    timestamp?: Date;
  };

  const [health, setHealth] = useState<HealthState>({ status: "idle" });

  const checkHealth = useCallback(
    async (targetUrl?: string) => {
      const base = (targetUrl ?? apiUrl).replace(/\/+$/, "");
      setHealth({ status: "checking" });
      const start = performance.now();
      try {
        const res = await fetch(`${base}/`, { signal: AbortSignal.timeout(5000) });
        const latency = Math.round(performance.now() - start);
        if (res.ok) {
          let text = "";
          try {
            const json = await res.json();
            text = JSON.stringify(json);
          } catch {
            text = await res.text();
          }
          setHealth({
            status: "healthy",
            latencyMs: latency,
            statusCode: res.status,
            message: text,
            timestamp: new Date(),
          });
        } else {
          setHealth({
            status: "error",
            latencyMs: latency,
            statusCode: res.status,
            message: `HTTP ${res.status} ${res.statusText}`,
            timestamp: new Date(),
          });
        }
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        const latency = Math.round(performance.now() - start);
        setHealth({
          status: "error",
          latencyMs: latency,
          message:
            err.name === "TimeoutError"
              ? "Connection timed out (5s)"
              : err.message || "Server unreachable",
          timestamp: new Date(),
        });
      }
    },
    [apiUrl],
  );

  useEffect(() => {
    if (open) {
      checkHealth();
    }
  }, [open, checkHealth]);

  // Handle escape key to close
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const handleSaveApiUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setApiBaseUrl(apiUrl);
    syncAlerts().catch(() => undefined);
    setSavedSuccess(true);
    checkHealth(apiUrl);
    setTimeout(() => setSavedSuccess(false), 2000);
  };

  const handleResetApiUrl = () => {
    resetApiBaseUrl();
    syncAlerts().catch(() => undefined);
    const defaultUrl = getApiBaseUrl();
    setApiUrlState(defaultUrl);
    setSavedSuccess(true);
    checkHealth(defaultUrl);
    setTimeout(() => setSavedSuccess(false), 2000);
  };

  const handleModelChange = (model: string) => {
    setModelPref(model);
    try {
      localStorage.setItem("nimbus_forecast_model", model);
    } catch {
      /* storage unavailable */
    }
    onForecastModelChange?.(model);
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2000);
  };

  const handleUnitChange = (unit: "metric" | "imperial") => {
    setUnitPref(unit);
    try {
      localStorage.setItem("nimbus_unit_pref", unit);
    } catch {
      /* storage unavailable */
    }
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2000);
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Application Settings"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 backdrop-blur-md bg-white/[0.03] animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[92dvh] sm:max-h-[88vh] flex flex-col rounded-3xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.5),inset_0_1px_0_0_rgba(255,255,255,0.3)] text-foreground relative overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Fixed Glass Modal Header */}
        <div className="shrink-0 flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-white/15 bg-white/[0.05] backdrop-blur-xl">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary shadow-sm">
              <Compass className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold font-mono uppercase tracking-wider text-foreground">
                  Nimbus Settings
                </h2>
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-white/10 text-muted-foreground border border-white/15">
                  v1.0.0
                </span>
              </div>
              <p className="text-[10px] text-muted-foreground font-mono hidden sm:block">
                Configuration, preferences & atmospheric sources
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-full border border-white/20 bg-white/10 hover:bg-white/20 active:scale-95 flex items-center justify-center transition-all text-muted-foreground hover:text-foreground"
            aria-label="Close settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Glass Modal Body */}
        <div className="overflow-y-auto p-4 sm:p-6 space-y-4 sm:space-y-5 flex-1 font-sans no-scrollbar">
          {/* Hero Card / App Description */}
          <div className="p-4 sm:p-5 rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg space-y-3">
            <p className="text-xs sm:text-sm text-foreground/80 leading-relaxed font-sans">
              Nimbus is an open-source atmospheric dynamics platform delivering high-fidelity
              numerical weather prediction (NOAA GFS & ECMWF IFS), interactive 2D OpenStreetMap
              navigation, deep vertical atmospheric sounding profiles, and realistic 3D digital
              globe rendering with volumetric clouds, wind streamlines, and physical optical
              phenomena detection.
            </p>
            <div className="pt-1">
              <div className="p-2.5 sm:p-3 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center gap-2 text-xs font-mono text-foreground shadow-sm">
                <span>Made with</span>
                <Heart className="h-3.5 w-3.5 text-rose-500 fill-rose-500 animate-pulse" />
                <span>by</span>
                <strong className="text-primary font-bold tracking-wide">
                  WayHike Technologies
                </strong>
              </div>
            </div>
          </div>

          {/* Guided Walkthrough Trigger Card */}
          {onStartTour && (
            <div className="p-4 sm:p-5 rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-yellow-400" />
                  <h3 className="text-xs sm:text-sm font-bold font-mono tracking-wide uppercase text-foreground">
                    Guided Walkthrough
                  </h3>
                </div>
                <span className="text-[9.5px] sm:text-[10px] font-mono text-muted-foreground uppercase px-2 py-0.5 rounded-md bg-white/10 border border-white/15">
                  Interactive Tour
                </span>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed font-sans">
                Take a step-by-step guided tour of the entire Nimbus application. Learn how to
                navigate the 2D map, drop coordinate pins to inspect vertical soundings, switch to
                the 3D globe, and control atmospheric weather layers.
              </p>
              <button
                type="button"
                onClick={onStartTour}
                className="w-full flex items-center justify-center gap-2 bg-primary hover:bg-primary/90 active:scale-[0.99] text-primary-foreground font-mono text-xs font-bold py-2.5 rounded-xl shadow-lg transition-all"
              >
                <Play className="h-3.5 w-3.5 fill-current" /> Start Interactive Walkthrough
              </button>
            </div>
          )}

          {/* Tools: the 3D effects demo and WRF downscaling */}
          <div className="p-4 sm:p-5 rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg space-y-2.5">
            <div className="flex items-center gap-2 border-b border-white/10 pb-2">
              <Activity className="h-4 w-4 text-primary" />
              <h3 className="text-xs sm:text-sm font-bold font-mono tracking-wide uppercase text-foreground">
                Tools
              </h3>
            </div>
            <Link
              to="/demo"
              onClick={onClose}
              className="flex items-center gap-3 rounded-xl border border-yellow-400/30 bg-yellow-500/10 p-3 transition-colors hover:bg-yellow-500/20"
            >
              <Zap className="h-5 w-5 shrink-0 text-yellow-300" />
              <span className="min-w-0 flex-1">
                <span className="block font-mono text-xs font-bold text-yellow-200">
                  3D Effects Demo
                </span>
                <span className="block text-[11px] text-muted-foreground">
                  Rain, snow, fog, lightning and the rainbow, with the sun at any time of day.
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </Link>
            {onOpenWrf && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenWrf();
                }}
                className="flex w-full items-center gap-3 rounded-xl border border-primary/30 bg-primary/10 p-3 text-left transition-colors hover:bg-primary/20"
              >
                <Wind className="h-5 w-5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-xs font-bold text-foreground">
                    WRF Downscaling
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    The daily ~2 km forecast, its location, and run status and logs.
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            )}
            {onOpenWrf && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenWrf("status");
                }}
                className="flex w-full items-center gap-3 rounded-xl border border-primary/30 bg-primary/10 p-3 text-left transition-colors hover:bg-primary/20"
              >
                <Activity className="h-5 w-5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-xs font-bold text-foreground">
                    Server status
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    GFS download, terrain data and the WRF queue, live.
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            )}
          </div>

          {onEditPlace && <SkyAlertsCard onEditPlace={onEditPlace} />}

          {/* User Preferences Card */}
          <div className="p-4 sm:p-5 rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg space-y-3.5">
            <div className="flex items-center gap-2 border-b border-white/10 pb-2">
              <Globe className="h-4 w-4 text-primary" />
              <h3 className="text-xs sm:text-sm font-bold font-mono tracking-wide uppercase text-foreground">
                User Preferences
              </h3>
            </div>

            <div className="space-y-3 font-mono text-xs">
              {/* Forecast Model Selection */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="text-foreground font-semibold block">Forecast Model</span>
                  <span className="text-[10px] text-muted-foreground">
                    Auto uses the best WRF run where one covers the pin, else GFS
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-white/[0.06] p-1 border border-white/15 w-full sm:w-auto">
                  {(
                    [
                      ["auto", "Auto"],
                      ["gfs", "GFS 0.25°"],
                      ["ifs", "IFS 0.25°"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleModelChange(id)}
                      className={`py-1.5 px-3 rounded-lg text-xs font-mono transition-all text-center ${
                        modelPref === id
                          ? "bg-primary text-primary-foreground font-bold shadow-sm"
                          : "text-muted-foreground hover:text-foreground hover:bg-white/10"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Units Selection */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2.5 border-t border-white/10">
                <div>
                  <span className="text-foreground font-semibold block">Units System</span>
                  <span className="text-[10px] text-muted-foreground">
                    Temperature, speed, and precipitation units
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/[0.06] p-1 border border-white/15 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => handleUnitChange("metric")}
                    className={`py-1.5 px-3 rounded-lg text-xs font-mono transition-all text-center ${
                      unitPref === "metric"
                        ? "bg-primary text-primary-foreground font-bold shadow-sm"
                        : "text-muted-foreground hover:text-foreground hover:bg-white/10"
                    }`}
                  >
                    Metric (°C, km/h)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUnitChange("imperial")}
                    className={`py-1.5 px-3 rounded-lg text-xs font-mono transition-all text-center ${
                      unitPref === "imperial"
                        ? "bg-primary text-primary-foreground font-bold shadow-sm"
                        : "text-muted-foreground hover:text-foreground hover:bg-white/10"
                    }`}
                  >
                    Imperial (°F, mph)
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Backend API Configuration & Health Check */}
          <div className="p-4 sm:p-5 rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg space-y-3.5">
            <div className="flex items-center justify-between border-b border-white/10 pb-2">
              <div className="flex items-center gap-2">
                <Radio className="h-4 w-4 text-primary" />
                <h3 className="text-xs sm:text-sm font-bold font-mono tracking-wide uppercase text-foreground">
                  Backend Server Endpoint
                </h3>
              </div>

              {/* Live Health Badge */}
              <div className="flex items-center gap-1.5 font-mono text-[10px]">
                {health.status === "checking" && (
                  <span className="flex items-center gap-1 text-yellow-400 bg-yellow-500/10 border border-yellow-500/30 px-2 py-0.5 rounded-full">
                    <Loader2 className="h-3 w-3 animate-spin" /> Checking...
                  </span>
                )}
                {health.status === "healthy" && (
                  <span className="flex items-center gap-1.5 text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-0.5 rounded-full">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />{" "}
                    Online ({health.latencyMs}ms)
                  </span>
                )}
                {health.status === "error" && (
                  <span className="flex items-center gap-1.5 text-rose-400 bg-rose-500/10 border border-rose-500/30 px-2.5 py-0.5 rounded-full">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400" /> Offline
                  </span>
                )}
              </div>
            </div>

            <form onSubmit={handleSaveApiUrl} className="space-y-3 font-mono text-xs">
              <div>
                <label className="text-[10px] uppercase text-muted-foreground block mb-1">
                  API Base URL
                </label>
                <input
                  type="text"
                  value={apiUrl}
                  onChange={(e) => setApiUrlState(e.target.value)}
                  placeholder="http://localhost:8000"
                  className="w-full rounded-xl bg-white/[0.08] border border-white/20 px-3 py-2 text-foreground text-xs focus:outline-none focus:ring-1 focus:ring-primary shadow-inner"
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2 justify-between items-stretch sm:items-center pt-1">
                <button
                  type="button"
                  onClick={() => checkHealth()}
                  disabled={health.status === "checking"}
                  className="py-2 px-3 rounded-xl border border-white/15 bg-white/10 hover:bg-white/20 text-xs font-mono text-foreground flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {health.status === "checking" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Activity className="h-3.5 w-3.5 text-primary" />
                  )}
                  Health Check
                </button>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleResetApiUrl}
                    className="flex-1 sm:flex-initial py-2 px-3 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-mono text-muted-foreground hover:text-foreground flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Reset Default
                  </button>
                  <button
                    type="submit"
                    className="flex-1 sm:flex-initial py-2 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-mono font-bold shadow-md transition-all"
                  >
                    {savedSuccess ? "Saved!" : "Save Endpoint"}
                  </button>
                </div>
              </div>
            </form>

            {/* Health Diagnostics Output Panel (100% Glassy - No Solid Black!) */}
            {health.status !== "idle" && (
              <div className="p-3 rounded-xl bg-white/[0.06] border border-white/15 font-mono text-[11px] space-y-2">
                <div className="flex items-center justify-between text-muted-foreground text-[10px] uppercase">
                  <span>Diagnostic Report</span>
                  <span>{health.timestamp ? health.timestamp.toLocaleTimeString() : ""}</span>
                </div>
                <div className="flex items-center gap-2">
                  {health.status === "healthy" ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  ) : health.status === "error" ? (
                    <XCircle className="h-4 w-4 text-rose-400 shrink-0" />
                  ) : (
                    <Loader2 className="h-4 w-4 text-yellow-400 animate-spin shrink-0" />
                  )}
                  <span
                    className={
                      health.status === "healthy"
                        ? "text-emerald-300 font-semibold"
                        : health.status === "error"
                          ? "text-rose-300 font-semibold"
                          : "text-yellow-300"
                    }
                  >
                    {health.status === "healthy"
                      ? `Connected (${health.statusCode ?? 200} OK) · Latency ${health.latencyMs}ms`
                      : health.status === "error"
                        ? `Health Check Failed: ${health.message}`
                        : "Testing connection to endpoint..."}
                  </span>
                </div>
                {health.message && health.status === "healthy" && (
                  <div className="text-[10px] text-muted-foreground bg-white/[0.06] p-2 rounded-lg overflow-x-auto border border-white/10 no-scrollbar">
                    <code>{health.message}</code>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Meteorological Sources & Attribution */}
          <div className="p-4 sm:p-5 rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg space-y-3 font-mono text-xs">
            <div className="flex items-center gap-2 border-b border-white/10 pb-2">
              <Shield className="h-4 w-4 text-primary" />
              <h3 className="text-xs sm:text-sm font-bold font-mono tracking-wide uppercase text-foreground">
                Data Sources & Citations
              </h3>
            </div>

            <ul className="space-y-2 text-[11px] text-muted-foreground">
              <li className="flex flex-col sm:flex-row sm:items-center justify-between py-1 border-b border-white/5 gap-0.5 sm:gap-2">
                <span className="text-foreground/90 font-medium">
                  CesiumJS 3D Virtual Globe Engine
                </span>
                <span className="text-muted-foreground">Cesium GS, Inc. (Apache 2.0)</span>
              </li>
              <li className="flex flex-col sm:flex-row sm:items-center justify-between py-1 border-b border-white/5 gap-0.5 sm:gap-2">
                <span className="text-foreground/90 font-medium">
                  NOAA Global Forecast System (GFS 0.25°)
                </span>
                <span className="text-muted-foreground">NCEP / NOAA</span>
              </li>
              <li className="flex flex-col sm:flex-row sm:items-center justify-between py-1 border-b border-white/5 gap-0.5 sm:gap-2">
                <span className="text-foreground/90 font-medium">
                  ECMWF Integrated Forecasting System (IFS 0.4°)
                </span>
                <span className="text-muted-foreground">ECMWF Open Data</span>
              </li>
              <li className="flex flex-col sm:flex-row sm:items-center justify-between py-1 border-b border-white/5 gap-0.5 sm:gap-2">
                <span className="text-foreground/90 font-medium">
                  EOxCloudless 2025 (Sentinel-2)
                </span>
                <span className="text-muted-foreground">EOX / Copernicus · CC BY-NC-SA 4.0</span>
              </li>
              <li className="flex flex-col sm:flex-row sm:items-center justify-between py-1 border-b border-white/5 gap-0.5 sm:gap-2">
                <span className="text-foreground/90 font-medium">
                  World Elevation 3D Terrain Service
                </span>
                <span className="text-muted-foreground">ArcGIS Elevation</span>
              </li>
              <li className="flex flex-col sm:flex-row sm:items-center justify-between py-1 border-b border-white/5 gap-0.5 sm:gap-2">
                <span className="text-foreground/90 font-medium">
                  World Transportation & Highway Overlay
                </span>
                <span className="text-muted-foreground">Esri / Garmin / HERE / © OSM</span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
