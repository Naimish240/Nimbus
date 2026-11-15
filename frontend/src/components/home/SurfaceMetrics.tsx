import type { SurfaceObs } from "@/lib/api-types";

export function SurfaceMetrics({ surface }: { surface: SurfaceObs | undefined }) {
  return (
    <div id="tour-pin-metrics">
      {surface ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 font-mono text-xs">
          <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
            <span className="text-[10px] text-muted-foreground uppercase block">Surface Temp</span>
            <span className="text-base font-bold text-foreground mt-1 block">
              {surface.t2m ?? "--"}°C
            </span>
          </div>
          <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
            <span className="text-[10px] text-muted-foreground uppercase block">Humidity (RH)</span>
            <span className="text-base font-bold text-cyan-400 mt-1 block">
              {surface.rh ?? "--"}%
            </span>
          </div>
          <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
            <span className="text-[10px] text-muted-foreground uppercase block">10m Wind</span>
            <span className="text-base font-bold text-emerald-400 mt-1 block">
              {surface.u10 !== undefined
                ? (() => {
                    const u = surface.u10,
                      v = surface.v10 || 0;
                    const dirDeg = Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360);
                    const spd = Math.round(Math.hypot(u, v) * 3.6);
                    return `${spd} km/h ${dirDeg}°`;
                  })()
                : "--"}
            </span>
          </div>
          <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
            <span className="text-[10px] text-muted-foreground uppercase block">Rain Rate</span>
            <span className="text-base font-bold text-blue-400 mt-1 block">
              {surface.precip ?? "--"} mm/h
            </span>
          </div>
          <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
            <span className="text-[10px] text-muted-foreground uppercase block">Cloud Cover</span>
            <span className="text-base font-bold text-slate-200 mt-1 block">
              {surface.clouds ?? "--"}%
            </span>
          </div>
          <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md">
            <span className="text-[10px] text-muted-foreground uppercase block">Visibility</span>
            <span className="text-base font-bold text-foreground mt-1 block">
              {surface.visibility_km ?? "--"} km
            </span>
          </div>
          <div className="rounded-xl border border-white/15 bg-white/[0.07] backdrop-blur-xl p-3 shadow-md col-span-2 sm:col-span-1 xl:col-span-2">
            <span className="text-[10px] text-muted-foreground uppercase block">
              Convective CAPE
            </span>
            <span className="text-base font-bold text-purple-400 mt-1 block">
              {surface.cape ?? "--"} J/kg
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
  );
}
