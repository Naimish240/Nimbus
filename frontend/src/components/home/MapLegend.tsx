import { CloudRain, Droplets, Thermometer, Wind } from "lucide-react";
import type { LayerToggles } from "@/components/globe/types";

/** Colour ramps for whichever heatmap and wind layers are on. */
export function MapLegend({ layerToggles }: { layerToggles: LayerToggles }) {
  return (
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
              <Droplets className="h-3.5 w-3.5 text-cyan-400" /> Relative Humidity Heatmap (RH)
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
  );
}
