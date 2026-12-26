import { Bell, CloudSun, Compass, Map, PersonStanding, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LatLon } from "@/lib/api-types";
import { placeText } from "@/lib/places";

export function AppHeader({
  location,
  view,
  onReturnTo2D,
  standing,
  onStand,
  onOpenSettings,
  onOpenForecast,
  onOpenPlaces,
  forecastActive,
  source,
}: {
  location: LatLon;
  /** Which forecast the pin shows (GFS, or a WRF run where one covers it). */
  source?: string;
  view: "2d" | "3d";
  onReturnTo2D: () => void;
  /** 3D only: looking around from the ground at the pin. */
  standing: boolean;
  onStand: () => void;
  onOpenSettings: () => void;
  onOpenForecast: () => void;
  onOpenPlaces: () => void;
  forecastActive: boolean;
}) {
  return (
    <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 p-3 sm:gap-4 sm:p-6 pt-[max(0.75rem,env(safe-area-inset-top))] sm:pt-[max(1.5rem,env(safe-area-inset-top))]">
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
            {placeText(location)}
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

      {/* Header right: Return to Map (3D), Forecast, Settings (3D demo and WRF are in Settings) */}
      <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
        {view === "3d" && (
          <button
            type="button"
            aria-pressed={standing}
            aria-label="Stand here"
            onClick={onStand}
            className={`glass-pill flex cursor-pointer items-center gap-1.5 px-3 py-2 font-mono text-xs font-medium transition-colors ${standing ? "text-primary" : "text-foreground hover:text-primary"}`}
            title={
              standing ? "Back to the view from above" : "Look around from the ground at the pin"
            }
          >
            <PersonStanding className="h-4 w-4 text-primary" />
            <span className="hidden sm:inline">{standing ? "Leave" : "Stand here"}</span>
          </button>
        )}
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

        {/* On a phone the 3D view already fills this row. */}
        <button
          type="button"
          onClick={onOpenPlaces}
          aria-label="Places and sky alerts"
          title="Your places and their sky alerts"
          className={`glass-pill cursor-pointer items-center gap-1.5 px-3 py-2 font-mono text-xs font-medium text-foreground transition-colors hover:text-primary ${view === "3d" ? "hidden sm:flex" : "flex"}`}
        >
          <Bell className="h-4 w-4 text-primary" />
          <span className="hidden sm:inline">Alerts</span>
        </button>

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
