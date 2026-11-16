import { CloudSun, Compass, Map, Settings, Wind } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LatLon } from "@/lib/api-types";

export function AppHeader({
  location,
  view,
  onReturnTo2D,
  onOpenSettings,
  onOpenWrf,
  wrfActive,
  onOpenForecast,
  forecastActive,
  source,
}: {
  location: LatLon;
  /** Which forecast the pin shows (GFS, or a WRF run where one covers it). */
  source?: string;
  view: "2d" | "3d";
  onReturnTo2D: () => void;
  onOpenSettings: () => void;
  onOpenWrf: () => void;
  wrfActive: boolean;
  onOpenForecast: () => void;
  forecastActive: boolean;
}) {
  return (
    <header
      className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 p-3 sm:gap-4 sm:p-6"
      // Phones with a notch: keep clear of the status bar.
      style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}
    >
      <div
        id="tour-brand-header"
        className="glass-pill pointer-events-auto flex min-w-0 items-center gap-2 px-3 py-1.5 text-foreground shadow-2xl sm:gap-3 sm:px-4 sm:py-2"
      >
        <span className="shrink-0 text-primary">
          <Compass className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h1 className="text-sm font-bold tracking-wide">Nimbus</h1>
          <p className="whitespace-nowrap font-mono text-[9px] uppercase tracking-wider text-muted-foreground sm:tracking-widest">
            {location.lat.toFixed(2)}°N {location.lon.toFixed(2)}°E
            {/* On wide screens the source sits on the same line; on phones, under it. */}
            {source && <span className="hidden sm:inline"> · {source}</span>}
          </p>
          {source && (
            <p className="whitespace-nowrap font-mono text-[9px] uppercase tracking-wider text-primary/80 sm:hidden">
              {source}
            </p>
          )}
        </div>
      </div>

      {/* Header Right Actions: Return to 2D Map (in 3D mode) & Settings */}
      <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
        {/* 3D Lightning & Rainbow Demo Screen (a test page; not on phones, where space is short) */}
        <a
          href="/demo"
          className="glass-pill hidden px-3 py-2 text-xs font-mono font-medium transition-colors sm:flex items-center gap-1.5 cursor-pointer text-yellow-300 hover:text-yellow-100 border border-yellow-400/30 bg-yellow-500/10"
          title="Interactive 3D Lightning & Rainbow Demo Screen"
        >
          <span>⚡🌈</span>
          <span className="hidden sm:inline">3D Demo</span>
        </a>

        {view === "3d" && (
          <Button
            id="tour-return-2d-btn"
            className="glass-pill px-3 py-2 text-xs font-mono font-medium flex items-center gap-1.5 text-foreground hover:text-primary transition-colors"
            variant="ghost"
            type="button"
            onClick={() => onReturnTo2D()}
          >
            <Map className="h-4 w-4 text-primary" />
            <span className="hidden sm:inline">Return to Map</span>
          </Button>
        )}

        <button
          id="tour-forecast-btn"
          type="button"
          onClick={onOpenForecast}
          className={`glass-pill px-3 py-2 text-xs font-mono font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${forecastActive ? "text-primary" : "text-foreground hover:text-primary"}`}
          title="Hourly and daily forecast at the pin"
        >
          <CloudSun className="h-4 w-4 text-primary" />
          <span className="hidden sm:inline">Forecast</span>
        </button>

        <button
          id="tour-wrf-btn"
          type="button"
          onClick={onOpenWrf}
          className={`glass-pill px-3 py-2 text-xs font-mono font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${wrfActive ? "text-primary" : "text-foreground hover:text-primary"}`}
          title="Run and view WRF downscaling"
        >
          <Wind className="h-4 w-4 text-primary" />
          <span className="hidden sm:inline">WRF</span>
        </button>

        <button
          id="tour-settings-btn"
          type="button"
          onClick={() => onOpenSettings()}
          className="glass-pill px-3 py-2 text-xs font-mono font-medium text-foreground hover:text-primary transition-colors flex items-center gap-1.5 cursor-pointer"
          title="App Settings & Tour"
        >
          <Settings className="h-4 w-4 text-primary" />
          <span className="hidden sm:inline">Settings</span>
        </button>
      </div>
    </header>
  );
}
