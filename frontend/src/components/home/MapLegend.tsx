import { CloudRain, Droplets, Slice, Thermometer, Wind } from "lucide-react";
import type { LayerToggles } from "@/components/globe/types";
import {
  cssGradient,
  rampPosition,
  HUMIDITY,
  PRECIPITATION,
  TEMPERATURE,
  WIND_SPEED,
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

/** Colour ramps with units for whichever layers are on. The ramps are the ones the layers draw with. */
export function MapLegend({
  layerToggles,
  hasVolume,
}: {
  layerToggles: LayerToggles;
  hasVolume: boolean;
}) {
  const icon = "h-3.5 w-3.5";
  return (
    <div className="pointer-events-auto rounded-2xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl px-4 py-2.5 text-foreground shadow-2xl max-w-full overflow-x-auto no-scrollbar shadow-[inset_0_1px_0_0_rgba(255,255,255,0.25)] flex flex-col gap-2 min-w-[300px] sm:min-w-[420px]">
      {layerToggles.temp && <Entry icon={<Thermometer className={icon} />} map={TEMPERATURE} />}
      {layerToggles.rain && (
        <Entry icon={<CloudRain className={icon} />} map={PRECIPITATION} note="surface" />
      )}
      {layerToggles.humidity && <Entry icon={<Droplets className={icon} />} map={HUMIDITY} />}
      {hasVolume && layerToggles.wind && (
        <Entry icon={<Wind className={icon} />} map={WIND_SPEED} note="arrows at 0.5–12 km" />
      )}
      {hasVolume && (layerToggles.clouds || layerToggles.rain) && (
        <p className="font-mono text-[9.5px] text-muted-foreground">
          {layerToggles.clouds && "Cloud sheets: opacity grows with cloud water + ice (g/kg). "}
          {layerToggles.rain && "Blue columns: rain, from the highest rainy level to the ground."}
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
