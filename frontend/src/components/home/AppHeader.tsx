import { Compass, Map, Settings, Wind } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LatLon } from "@/lib/api-types";

export function AppHeader({
  location,
  view,
  onReturnTo2D,
  onOpenSettings,
  onOpenWrf,
  wrfActive,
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
}) {
  return (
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
            {source ? ` · ${source}` : ""}
          </p>
        </div>
      </div>

      {/* Header Right Actions: Return to 2D Map (in 3D mode) & Settings */}
      <div className="pointer-events-auto flex items-center gap-2">
        {/* 3D Lightning & Rainbow Demo Screen */}
        <a
          href="/demo"
          className="glass-pill px-3 py-2 text-xs font-mono font-medium transition-colors flex items-center gap-1.5 cursor-pointer text-yellow-300 hover:text-yellow-100 border border-yellow-400/30 bg-yellow-500/10"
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
