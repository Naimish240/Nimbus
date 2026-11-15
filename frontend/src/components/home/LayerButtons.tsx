import { Cloud, CloudRain, Droplets, Layers, Slice, Thermometer, Wind } from "lucide-react";
import type { LayerToggles, SliceAxis } from "@/components/globe/types";

export function LayerButtons({
  layerToggles,
  heatmapIntensity,
  sliceAxis,
  onToggle,
  onIntensity,
  onSliceAxis,
}: {
  layerToggles: LayerToggles;
  heatmapIntensity: number;
  sliceAxis: SliceAxis;
  onToggle: (key: keyof LayerToggles) => void;
  onIntensity: (value: number) => void;
  onSliceAxis: (axis: SliceAxis) => void;
}) {
  return (
    <>
      <div className="flex flex-nowrap justify-between sm:justify-center items-center gap-1 sm:gap-2.5 w-full min-w-0 text-[10px] font-mono">
        {/* Scalar Heatmap: Rain (mutually exclusive) */}
        <button
          type="button"
          onClick={() => onToggle("rain")}
          className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.rain ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
          title="Precipitation Radar Heatmap"
        >
          <CloudRain className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
          <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">Rain</span>
        </button>

        {/* Scalar Heatmap: Temp (mutually exclusive) */}
        <button
          type="button"
          onClick={() => onToggle("temp")}
          className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.temp ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
          title="Temperature Heatmap"
        >
          <Thermometer className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
          <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">Temp</span>
        </button>

        {/* Scalar Heatmap: Humidity (mutually exclusive) */}
        <button
          type="button"
          onClick={() => onToggle("humidity")}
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
          onClick={() => onToggle("clouds")}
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
          onClick={() => onToggle("wind")}
          className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.wind ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
          title="Wind Streamline Vectors"
        >
          <Wind className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
          <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">Wind</span>
        </button>

        {/* Vertical cross-section through the pin */}
        <button
          type="button"
          onClick={() => onToggle("slice")}
          className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.slice ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
          title="Vertical cross-section of cloud, rain and humidity through the pin"
        >
          <Slice className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
          <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
            Slice
          </span>
        </button>

        {/* Transparent Roads Overlay */}
        <button
          type="button"
          onClick={() => onToggle("roads")}
          className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 sm:py-2.5 sm:px-2 flex-1 min-w-0 sm:flex-initial sm:w-14 md:w-16 rounded-2xl transition-all shrink ${layerToggles.roads ? "bg-primary/20 text-primary border border-primary/40 shadow-lg" : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground border border-transparent"}`}
          title="Transparent Roads & Highway Overlay"
        >
          <Layers className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />{" "}
          <span className="text-[8.5px] sm:text-[10px] leading-none truncate max-w-full">
            Roads
          </span>
        </button>
      </div>

      {layerToggles.slice && (
        <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-foreground/5 border border-border/30 w-full min-w-0">
          <span className="text-[9px] sm:text-[10px] text-muted-foreground uppercase font-mono tracking-wider whitespace-nowrap shrink-0">
            Slice direction
          </span>
          {(["we", "sn"] as const).map((axis) => (
            <button
              key={axis}
              type="button"
              onClick={() => onSliceAxis(axis)}
              className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold border transition-colors ${sliceAxis === axis ? "bg-primary/20 text-primary border-primary/40" : "bg-foreground/5 text-muted-foreground border-transparent hover:text-foreground"}`}
            >
              {axis === "we" ? "West–East" : "South–North"}
            </button>
          ))}
        </div>
      )}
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
            onChange={(e) => onIntensity(Number(e.target.value))}
            className="flex-1 min-w-0 accent-primary cursor-pointer h-1.5 rounded-lg bg-foreground/10"
          />
          <span className="text-foreground font-bold text-[9.5px] sm:text-[10px] font-mono min-w-[28px] sm:min-w-[32px] text-right shrink-0">
            {Math.round(heatmapIntensity * 100)}%
          </span>
        </div>
      )}
    </>
  );
}
