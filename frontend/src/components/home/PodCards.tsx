import { Sparkles, Zap } from "lucide-react";
import type { ProfileResponse } from "@/lib/api-types";

export function PodCards({
  pod,
  unavailable = false,
}: {
  pod: ProfileResponse["pod"] | undefined;
  /** The source has no PoD scores (WRF runs). */
  unavailable?: boolean;
}) {
  if (unavailable) {
    return (
      <p className="rounded-xl border border-white/15 bg-white/[0.07] p-3 font-mono text-[11px] text-muted-foreground">
        Lightning and rainbow scores need CAPE and sun position from the global models; WRF runs do
        not provide them.
      </p>
    );
  }
  return (
    <div id="tour-pin-pod">
      {pod ? (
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
                className={`px-2 py-0.5 rounded-lg text-xs font-bold ${pod.lightning.pod >= 50 ? "bg-red-500/30 text-red-300 border border-red-500/50" : pod.lightning.pod >= 25 ? "bg-yellow-500/30 text-yellow-300 border border-yellow-500/50" : "bg-white/10 text-white/70"}`}
              >
                {pod.lightning.pod}% · {pod.lightning.level}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground font-sans">
              Evaluated from convective available potential energy (CAPE: {pod.lightning.cape_jkg}{" "}
              J/kg), precipitation downdrafts ({pod.lightning.precip_mmh} mm/h), and deep
              cumulonimbus cloud presence.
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
                className={`px-2 py-0.5 rounded-lg text-xs font-bold ${pod.rainbow.pod >= 50 ? "bg-emerald-500/30 text-emerald-300 border border-emerald-500/50" : pod.rainbow.pod >= 25 ? "bg-cyan-500/30 text-cyan-300 border border-cyan-500/50" : "bg-white/10 text-white/70"}`}
              >
                {pod.rainbow.pod}% · {pod.rainbow.level}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground font-sans">
              Primary optical refraction condition: Sun elevation {pod.rainbow.sun_elevation_deg}°
              (critical limit 42°). Look towards <strong>{pod.rainbow.direction_label}</strong> with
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
  );
}
