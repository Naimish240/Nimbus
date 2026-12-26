import { Activity, Bell, Globe, Thermometer } from "lucide-react";
import { Button } from "@/components/ui/button";
import SoundingChart from "@/components/SoundingChart";
import { DataStamp } from "@/components/home/DataStamp";
import { PodCards } from "@/components/home/PodCards";
import { SurfaceMetrics } from "@/components/home/SurfaceMetrics";
import { TimelineCard } from "@/components/home/TimelineCard";
import type { LatLon, ProfileResponse } from "@/lib/api-types";
import { placeText } from "@/lib/places";

export type PinTab = "overview" | "chart";

/** Full-screen analysis of a pinned coordinate: surface metrics, PoD scores, sounding chart. */
export function PinnedProfilePanel({
  point,
  view,
  profile,
  error,
  model,
  mobileTab,
  index,
  count,
  offsets,
  isPlaying,
  timeText,
  dateText,
  onTabChange,
  onIndexChange,
  onTogglePlay,
  onLaunch3D,
  onSavePlace,
  onClose,
}: {
  point: LatLon;
  view: "2d" | "3d";
  profile: ProfileResponse | undefined;
  error: Error | null;
  model: string;
  mobileTab: PinTab;
  index: number;
  count: number;
  /** Minutes from the first step to each step. */
  offsets: number[];
  isPlaying: boolean;
  timeText: string;
  dateText: string;
  onTabChange: (tab: PinTab) => void;
  onIndexChange: (index: number) => void;
  onTogglePlay: () => void;
  onLaunch3D: (point: LatLon) => void;
  onSavePlace: (point: LatLon) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 p-2 sm:p-4 lg:p-6 flex items-center justify-center backdrop-blur-md bg-white/[0.03] animate-in fade-in duration-200">
      <div className="w-full h-full max-w-7xl max-h-[98dvh] rounded-3xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.5),inset_0_1px_0_0_rgba(255,255,255,0.3)] p-3.5 sm:p-5 lg:p-6 flex flex-col overflow-hidden text-foreground">
        {/* Top Bar with Coordinates, Launch 3D, and 'X' Button */}
        <div className="flex items-center justify-between pb-3 sm:pb-4 border-b border-white/15 shrink-0 gap-2 sm:gap-3">
          <div>
            <span className="font-mono text-[9px] sm:text-[10px] uppercase tracking-widest text-muted-foreground">
              Pinned Coordinate Analysis
            </span>
            <h2 className="font-mono text-sm sm:text-lg lg:text-xl font-bold text-foreground mt-0.5">
              {placeText(point, 4)}
            </h2>
            {profile?.nearest_grid && (
              <p className="font-mono text-[10px] sm:text-[11px] text-muted-foreground hidden sm:block">
                Nearest Model Grid: {placeText(profile.nearest_grid, 4)}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onSavePlace(point)}
              aria-label="Save this place for sky alerts"
              title="Save this place for sky alerts"
              className="rounded-xl border border-white/20 bg-white/10 p-2 text-primary transition-all hover:bg-white/20 sm:p-2.5"
            >
              <Bell className="h-4 w-4 sm:h-5 sm:w-5" />
            </button>
            {view === "2d" ? (
              <Button
                id="tour-launch-3d-btn"
                type="button"
                onClick={() => onLaunch3D(point)}
                className="bg-white/[0.08] hover:bg-white/[0.15] text-foreground font-mono text-[11px] sm:text-xs font-bold py-2 px-3 sm:py-2.5 sm:px-4 rounded-xl border border-white/20 backdrop-blur-xl shadow-lg flex items-center gap-1.5 sm:gap-2 transition-all active:scale-95"
              >
                <Globe className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-white" />
                <span>Launch 3D</span>
                <span className="hidden sm:inline">Globe Here</span>
              </Button>
            ) : (
              <Button
                type="button"
                onClick={onClose}
                className="bg-white/[0.08] hover:bg-white/[0.15] text-foreground font-mono text-[11px] sm:text-xs font-bold py-2 px-3 sm:py-2.5 sm:px-4 rounded-xl border border-white/20 backdrop-blur-xl shadow-lg flex items-center gap-1.5 sm:gap-2 transition-all active:scale-95"
              >
                <Globe className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-white" />
                <span>Back to 3D Globe</span>
              </Button>
            )}
            <button
              type="button"
              onClick={onClose}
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
              mobileTab === "chart" ? "hidden lg:flex" : "flex"
            }`}
          >
            {/* Forecast Time Scrubber Widget (Interactive Timeline on Overview) */}
            <TimelineCard
              index={index}
              count={count}
              offsets={offsets}
              isPlaying={isPlaying}
              timeText={timeText}
              dateText={dateText}
              onChange={onIndexChange}
              onTogglePlay={onTogglePlay}
            />
            <DataStamp
              model={model}
              initTime={profile?.init_time}
              validTime={profile?.valid_time}
              error={profile ? null : error}
            />

            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                <Activity className="h-4 w-4 text-primary" /> Surface & Convective Metrics
              </span>
              {profile?.nearest_grid && (
                <span className="font-mono text-[10px] text-muted-foreground/80">
                  Grid: {placeText(profile.nearest_grid, 2)}
                </span>
              )}
            </div>

            {/* Surface Weather Summary Grid */}
            <div id="tour-pin-metrics">
              <SurfaceMetrics surface={profile?.surface} />
            </div>

            {/* Probability of Detection (PoD) Cards */}
            <div id="tour-pin-pod">
              <PodCards pod={profile?.pod} />
            </div>
          </div>

          {/* ── RIGHT SIDE: Vertical Sounding Chart ── */}
          <div
            className={`lg:col-span-6 xl:col-span-6 flex flex-col h-full min-h-0 overflow-hidden ${
              mobileTab === "overview" ? "hidden lg:flex" : "flex"
            }`}
          >
            <div id="tour-pin-sounding" className="w-full h-full flex-1 min-h-0 flex flex-col">
              {profile?.sounding && profile.sounding.length > 0 ? (
                <SoundingChart sounding={profile.sounding} />
              ) : (
                <div className="flex-1 min-h-0 flex items-center justify-center rounded-2xl border border-dashed border-white/20 bg-white/[0.07] backdrop-blur-xl p-4">
                  <span
                    className={`font-mono text-xs text-muted-foreground ${error ? "" : "animate-pulse"}`}
                  >
                    {error ? "Vertical sounding unavailable" : "Loading Vertical Sounding Data..."}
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
            onClick={() => onTabChange("overview")}
            className={`flex-1 py-2 px-3 rounded-lg font-bold transition-all flex items-center justify-center gap-1.5 ${
              mobileTab === "overview"
                ? "bg-primary text-primary-foreground shadow-md"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Activity className="h-3.5 w-3.5" /> Overview
          </button>
          <button
            type="button"
            onClick={() => onTabChange("chart")}
            className={`flex-1 py-2 px-3 rounded-lg font-bold transition-all flex items-center justify-center gap-1.5 ${
              mobileTab === "chart"
                ? "bg-primary text-primary-foreground shadow-md"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Thermometer className="h-3.5 w-3.5" /> Sounding Chart
          </button>
        </div>
      </div>
    </div>
  );
}
