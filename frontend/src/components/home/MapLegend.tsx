import { useState } from "react";
import { ChevronDown, CloudRain, Droplets, Slice, Thermometer, Wind } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import type { LayerToggles } from "@/components/globe/types";
import { ARROW_AGL_M, windColor } from "@/components/globe/layers/wind";
import {
  cssGradient,
  rampPosition,
  HUMIDITY,
  PRECIPITATION,
  TEMPERATURE,
  type ColorMap,
} from "@/lib/colormap";

function Bar({ map }: { map: ColorMap }) {
  const lo = rampPosition(map, map.stops[0]!.at);
  const hi = rampPosition(map, map.stops[map.stops.length - 1]!.at);
  return (
    <div className="flex flex-col gap-1">
      <div
        className="h-2.5 w-full rounded-full border border-white/20 shadow-inner"
        style={{ background: cssGradient(map) }}
      />
      <div className="relative h-3 font-mono text-[9px] font-semibold text-muted-foreground">
        {map.ticks.map((t) => (
          <span
            key={t}
            className="absolute -translate-x-1/2"
            style={{ left: `${((rampPosition(map, t) - lo) / (hi - lo)) * 100}%` }}
          >
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

function Entry({ icon, map, note }: { icon: React.ReactNode; map: ColorMap; note?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between font-mono text-[10px] sm:text-[11px] font-bold">
        <span className="flex items-center gap-1.5 text-foreground">
          {icon} {map.title} ({map.units})
        </span>
        {note && (
          <span className="text-[9px] text-muted-foreground uppercase tracking-widest font-normal">
            {note}
          </span>
        )}
      </div>
      <Bar map={map} />
    </div>
  );
}

/** The wind arrows use four colours by speed (see layers/wind.ts). */
const WIND_BANDS: [string, number][] = [
  ["< 5", 2],
  ["5–10", 7],
  ["10–15", 12],
  ["> 15", 20],
];

function WindEntry() {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between font-mono text-[10px] sm:text-[11px] font-bold">
        <span className="flex items-center gap-1.5 text-foreground">
          <Wind className="h-3.5 w-3.5" /> Wind speed (m/s)
        </span>
        <span className="text-[9px] text-muted-foreground uppercase tracking-widest font-normal">
          arrows {ARROW_AGL_M} m above ground
        </span>
      </div>
      <div className="grid grid-cols-4 gap-1">
        {WIND_BANDS.map(([label, speed]) => (
          <div key={label} className="flex flex-col gap-1">
            <div
              className="h-2.5 rounded-full border border-white/20"
              style={{ background: windColor(speed) }}
            />
            <span className="text-center font-mono text-[9px] font-semibold text-muted-foreground">
              {label}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Colour ramps with units for whichever layers are on. The ramps are the ones the layers draw with. */
export function MapLegend({
  layerToggles,
  hasVolume,
}: {
  layerToggles: LayerToggles;
  hasVolume: boolean;
}) {
  const icon = "h-3.5 w-3.5";
  const isMobile = useIsMobile();
  // Allow toggling/minimizing on all screen sizes (mobile, tablet, desktop)
  const [open, setOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("nimbus:legend-open");
      if (saved !== null) return saved === "true";
    } catch {}
    return !isMobile;
  });

  const toggleOpen = (val: boolean) => {
    setOpen(val);
    try {
      localStorage.setItem("nimbus:legend-open", String(val));
    } catch {}
  };

  const expanded = open;
  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => toggleOpen(true)}
        className="pointer-events-auto flex items-center gap-1.5 self-center rounded-full border border-white/25 bg-slate-900/45 hover:bg-slate-900/70 px-3.5 py-1.5 font-mono text-[10px] font-bold text-foreground shadow-xl backdrop-blur-3xl transition-all cursor-pointer hover:border-white/40 active:scale-95"
        title="Show precipitation, wind speed & layer scale"
      >
        <span>Scale & Legend</span>
        <ChevronDown className="h-3 w-3 rotate-180" />
      </button>
    );
  }
  return (
    <div className="pointer-events-auto rounded-2xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl px-4 py-2.5 text-foreground shadow-2xl max-w-full overflow-x-auto no-scrollbar shadow-[inset_0_1px_0_0_rgba(255,255,255,0.25)] flex flex-col gap-2 w-full sm:w-auto sm:min-w-[420px]">
      <div className="flex items-center justify-between font-mono text-[10px] font-bold text-muted-foreground border-b border-white/10 pb-1 mb-0.5">
        <span className="uppercase tracking-widest text-[9px] text-muted-foreground/80">
          Scale & Legend
        </span>
        <button
          type="button"
          onClick={() => toggleOpen(false)}
          className="flex items-center gap-1 text-[9px] uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors cursor-pointer px-1.5 py-0.5 rounded-md hover:bg-white/10"
          title="Minimize scale"
          aria-label="Minimize scale"
        >
          <span>Minimize</span>
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>
      {layerToggles.temp && <Entry icon={<Thermometer className={icon} />} map={TEMPERATURE} />}
      {layerToggles.rain && (
        <Entry icon={<CloudRain className={icon} />} map={PRECIPITATION} note="surface" />
      )}
      {layerToggles.humidity && <Entry icon={<Droplets className={icon} />} map={HUMIDITY} />}
      {hasVolume && layerToggles.wind && <WindEntry />}
      {hasVolume && (layerToggles.clouds || layerToggles.rain) && (
        <p className="font-mono text-[9.5px] text-muted-foreground">
          {layerToggles.clouds &&
            "Clouds and fog are drawn in 3D from the forecast's cloud and humidity. "}
          {layerToggles.rain && "Rain and snow fall where the forecast has precipitation."}
        </p>
      )}
      {hasVolume && layerToggles.slice && (
        <p className="flex items-center gap-1.5 font-mono text-[9.5px] text-muted-foreground">
          <Slice className="h-3 w-3" /> Slice: white = cloud, blue = rain, faint blue = humid air.
        </p>
      )}
    </div>
  );
}
