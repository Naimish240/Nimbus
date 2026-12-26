import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  Cloudy,
  Droplets,
  Eye,
  Gauge,
  Haze,
  Loader2,
  Moon,
  Sun,
  Thermometer,
  Umbrella,
  Wind,
  X,
  type LucideIcon,
} from "lucide-react";
import { pointForecastQuery } from "@/lib/api";
import type { LatLon, NearbySpot, PointHour, PointSource } from "@/lib/api-types";
import { NearbySpots } from "@/components/home/NearbySpots";
import { MAX_PLACES, placeText, samePlace, usePlaces } from "@/lib/places";
import { isWrf, pointSourceParam, type Source } from "@/lib/sources";
import {
  compass,
  conditionOf,
  currentIndex,
  dailySummaries,
  feelsLike,
  type Condition,
} from "@/lib/conditions";

const ICONS: Record<Condition["key"], [LucideIcon, LucideIcon]> = {
  // [day, night]
  clear: [Sun, Moon],
  "mostly-clear": [CloudSun, CloudMoon],
  "partly-cloudy": [CloudSun, CloudMoon],
  "mostly-cloudy": [Cloud, Cloud],
  overcast: [Cloudy, Cloudy],
  fog: [CloudFog, CloudFog],
  haze: [Haze, Haze],
  drizzle: [CloudDrizzle, CloudDrizzle],
  rain: [CloudRain, CloudRain],
  "heavy-rain": [CloudRain, CloudRain],
  snow: [CloudSnow, CloudSnow],
  thunder: [CloudLightning, CloudLightning],
};

const ICON_TINT: Partial<Record<Condition["key"], string>> = {
  clear: "text-amber-300",
  "mostly-clear": "text-amber-200",
  "partly-cloudy": "text-amber-100",
  rain: "text-sky-300",
  "heavy-rain": "text-sky-400",
  drizzle: "text-sky-200",
  snow: "text-white",
  thunder: "text-yellow-300",
};

function CondIcon({ c, className }: { c: Condition; className?: string }) {
  const Icon = ICONS[c.key][c.night ? 1 : 0];
  const tint =
    c.night && (c.key === "clear" || c.key === "mostly-clear")
      ? "text-indigo-200"
      : ICON_TINT[c.key];
  return <Icon className={`${className ?? ""} ${tint ?? "text-white/80"}`} />;
}

const SOURCE_STYLE: Record<PointSource, string> = {
  d03: "bg-emerald-500/25 text-emerald-200 border-emerald-400/40",
  d02: "bg-emerald-500/25 text-emerald-200 border-emerald-400/40",
  d01: "bg-sky-500/25 text-sky-200 border-sky-400/40",
  gfs: "bg-white/10 text-white/70 border-white/20",
  ifs: "bg-violet-500/25 text-violet-200 border-violet-400/40",
};

const LABEL = "font-mono text-[10px] uppercase tracking-widest text-muted-foreground";
const deg = (t: number | null) => (t === null ? "–" : `${Math.round(t)}°`);
/** "5 PM", or "5:30 PM" for a WRF step between hours. */
const hourText = (iso: string) => {
  const d = new Date(Date.parse(iso));
  return d.toLocaleTimeString(
    undefined,
    d.getMinutes() ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric" },
  );
};
const kmh = (ms: number | null) => (ms === null ? "–" : `${Math.round(ms * 3.6)} km/h`);

/** Which models the series uses, in order, as "WRF 2 km until 05:30, then GFS 0.25°". */
function sourceRuns(hours: PointHour[]) {
  const runs: {
    source: PointSource;
    runId: string | null;
    label?: string;
    from: string;
    to: string;
  }[] = [];
  for (const h of hours) {
    const last = runs[runs.length - 1];
    if (last && last.source === h.source && last.runId === h.run_id) last.to = h.time;
    else {
      const seg: (typeof runs)[number] = {
        source: h.source,
        runId: h.run_id,
        from: h.time,
        to: h.time,
      };
      if (h.label) seg.label = h.label;
      runs.push(seg);
    }
  }
  return runs;
}

function Detail({
  icon: Icon,
  label,
  value,
  sub,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  sub?: string | undefined;
}) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.06] p-3">
      <div className={`${LABEL} flex items-center gap-1.5`}>
        <Icon className="h-3 w-3" />
        {label}
      </div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
      {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

const dayTime = (iso: string) =>
  new Date(Date.parse(iso)).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
  });

export function ForecastPanel({
  point,
  source = "auto",
  onClose,
  onPlace,
  onSpot,
  onSavePlace,
}: {
  point: LatLon;
  /** The source chosen in the model selector: auto, gfs, ifs or one WRF run. */
  source?: Source;
  onClose: () => void;
  /** Go to a saved place. */
  onPlace: (place: LatLon) => void;
  /** Show a better spot nearby, at its time. */
  onSpot: (spot: NearbySpot) => void;
  onSavePlace: (place: LatLon) => void;
}) {
  const places = usePlaces();
  const saved = places.some((p) => samePlace(p, point));
  const q = useQuery(pointForecastQuery(point, pointSourceParam(source)));
  const data = q.data;
  const now = Date.now();

  const view = useMemo(() => {
    if (!data || !data.hours.length) return null;
    const i = currentIndex(data.hours, now);
    const cur = data.hours[i];
    if (!cur) return null;
    return {
      cur,
      cond: conditionOf(cur, data.lat, data.lon),
      next: data.hours
        .slice(i)
        .filter((h) => Date.parse(h.time) <= Date.parse(cur.time) + 24 * 3_600_000),
      days: dailySummaries(data.hours, data.lat, data.lon, now),
      runs: sourceRuns(data.hours.slice(i)),
    };
    // `now` changes every render; the data is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const range = useMemo(() => {
    const t = view?.days.flatMap((d) => [d.lo, d.hi]).filter((v): v is number => v !== null) ?? [];
    return t.length ? { min: Math.min(...t), max: Math.max(...t) } : { min: 0, max: 1 };
  }, [view]);

  return (
    <aside className="pointer-events-auto absolute bottom-3 left-3 right-3 top-20 z-30 flex flex-col overflow-hidden rounded-3xl border border-white/25 bg-slate-900/55 text-foreground shadow-2xl backdrop-blur-3xl sm:left-auto sm:top-24 sm:w-[400px]">
      <div className="flex items-center justify-between border-b border-white/15 px-4 py-3">
        <div className="min-w-0">
          <h2 className="font-mono text-sm font-bold uppercase tracking-wider">Forecast</h2>
          <p className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            {placeText(point)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close forecast"
          className="rounded-lg p-1 text-muted-foreground hover:bg-white/10 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex shrink-0 gap-1.5 overflow-x-auto px-4 pt-3" aria-label="Saved places">
        {places.map((p) => (
          <button
            key={`${p.lat},${p.lon}`}
            type="button"
            onClick={() => onPlace({ lat: p.lat, lon: p.lon })}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-xs ${samePlace(p, point) ? "border-primary/50 bg-primary/20 text-primary" : "border-white/15 bg-white/10 hover:bg-white/20"}`}
          >
            {p.name}
          </button>
        ))}
        {!saved && places.length < MAX_PLACES && (
          <button
            type="button"
            onClick={() => onSavePlace(point)}
            className="shrink-0 rounded-full border border-dashed border-white/25 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            + Save this place
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
        {q.isPending && (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading the forecast…
          </div>
        )}
        {q.error && !data && <p className="py-10 text-sm text-red-300">{q.error.message}</p>}
        {data && data.hours.length === 0 && (
          <p className="py-10 text-sm text-muted-foreground">No forecast hours for this source.</p>
        )}

        {view && data && (
          <>
            {/* Now */}
            <section className="flex items-center gap-4 py-5">
              <CondIcon c={view.cond} className="h-16 w-16 shrink-0" />
              <div className="min-w-0">
                <div className="text-5xl font-light leading-none">{deg(view.cur.t2)}</div>
                <div className="mt-1 text-sm font-medium">{view.cond.text}</div>
                <div className="text-xs text-muted-foreground">
                  {view.cur.t2 !== null &&
                    `Feels like ${deg(feelsLike(view.cur.t2, view.cur.rh2 ?? 50, view.cur.wind_speed ?? 0))}`}
                  {view.days[0] && ` · H ${deg(view.days[0].hi)} L ${deg(view.days[0].lo)}`}
                </div>
              </div>
            </section>

            {/* Which model each part of the forecast comes from */}
            <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[10px]">
              {view.runs.map((r, k) => (
                <span
                  key={k}
                  className={`max-w-full truncate rounded-full border px-2 py-0.5 font-mono ${SOURCE_STYLE[r.source]}`}
                >
                  {r.label ?? data.sources[r.source]}
                  {view.runs.length > 1 && ` · ${hourText(r.from)}–${hourText(r.to)}`}
                </span>
              ))}
            </div>

            {isWrf(source) && (
              <p className="mb-3 text-[11px] text-muted-foreground">
                This run covers {dayTime(data.hours[0]!.time)} to{" "}
                {dayTime(data.hours[data.hours.length - 1]!.time)}; there is no forecast outside it.
              </p>
            )}

            <NearbySpots point={point} onGo={onSpot} />

            {/* Hourly */}
            <section className="rounded-2xl border border-white/10 bg-white/[0.06] p-3">
              <div className={LABEL}>Next 24 hours</div>
              <div className="-mx-1 mt-2 flex gap-1 overflow-x-auto pb-1">
                {view.next.map((h, k) => {
                  const c = conditionOf(h, data.lat, data.lon);
                  return (
                    <div
                      key={h.time}
                      className="flex w-12 shrink-0 flex-col items-center gap-1 py-1"
                    >
                      <span className="text-[11px] text-muted-foreground">
                        {k === 0 ? "Now" : hourText(h.time)}
                      </span>
                      <CondIcon c={c} className="h-5 w-5" />
                      <span className="text-sm font-medium">{deg(h.t2)}</span>
                      <span className="h-3 text-[10px] text-sky-300">
                        {(h.precip ?? 0) >= 0.1 ? `${(h.precip ?? 0).toFixed(1)}` : ""}
                      </span>
                      <span
                        className={`h-1 w-1 rounded-full ${h.source === "gfs" ? "bg-white/30" : h.source === "ifs" ? "bg-violet-300" : h.source === "d02" || h.source === "d03" ? "bg-emerald-300" : "bg-sky-300"}`}
                        title={h.label ?? data.sources[h.source]}
                      />
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Daily */}
            <section className="mt-3 rounded-2xl border border-white/10 bg-white/[0.06] p-3">
              <div className={LABEL}>Daily</div>
              <ul className="mt-1 divide-y divide-white/10">
                {view.days.map((d) => {
                  const span = Math.max(1, range.max - range.min);
                  const left = d.lo === null ? 0 : ((d.lo - range.min) / span) * 100;
                  const width =
                    d.lo === null || d.hi === null ? 0 : Math.max(4, ((d.hi - d.lo) / span) * 100);
                  return (
                    <li
                      key={d.day}
                      className="grid grid-cols-[5.5rem_1.5rem_2.75rem_1fr] items-center gap-2 py-2 text-sm"
                    >
                      <span className="truncate">{d.label}</span>
                      <CondIcon c={d.condition} className="h-5 w-5" />
                      <span className="text-[11px] text-sky-300">
                        {d.precip >= 0.1 ? `${d.precip.toFixed(1)} mm` : ""}
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="w-7 text-right text-muted-foreground">{deg(d.lo)}</span>
                        <span className="relative h-1.5 flex-1 rounded-full bg-white/10">
                          <span
                            className="absolute inset-y-0 rounded-full bg-gradient-to-r from-sky-300 via-amber-200 to-orange-400"
                            style={{ left: `${left}%`, width: `${width}%` }}
                          />
                        </span>
                        <span className="w-7">{deg(d.hi)}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              {view.days.some((d) => d.hours < 24) && (
                <p className="mt-1 text-[10px] text-muted-foreground">
                  Days at the ends cover only the hours forecast.
                </p>
              )}
            </section>

            {/* Details for now */}
            <section className="mt-3 grid grid-cols-2 gap-2">
              <Detail
                icon={Wind}
                label="Wind"
                value={kmh(view.cur.wind_speed)}
                sub={view.cur.wind_dir !== null ? `from ${compass(view.cur.wind_dir)}` : undefined}
              />
              <Detail
                icon={Droplets}
                label="Humidity"
                value={view.cur.rh2 === null ? "–" : `${Math.round(view.cur.rh2)}%`}
              />
              <Detail
                icon={Umbrella}
                label="Precipitation"
                value={`${(view.cur.precip ?? 0).toFixed(1)} mm/h`}
                sub={view.days[0] ? `${view.days[0].precip.toFixed(1)} mm today` : undefined}
              />
              <Detail
                icon={Cloud}
                label="Cloud cover"
                value={view.cur.cloud === null ? "–" : `${Math.round(view.cur.cloud)}%`}
              />
              <Detail
                icon={Eye}
                label="Visibility"
                value={
                  view.cur.vis === null
                    ? "–"
                    : view.cur.vis >= 10_000
                      ? "10+ km"
                      : `${(view.cur.vis / 1000).toFixed(1)} km`
                }
              />
              <Detail
                icon={Gauge}
                label="CAPE"
                value={view.cur.cape === null ? "–" : `${Math.round(view.cur.cape)} J/kg`}
                sub={
                  (view.cur.cape ?? 0) >= 1000
                    ? "Storm energy: high"
                    : (view.cur.cape ?? 0) >= 300
                      ? "Storm energy: some"
                      : "Stable"
                }
              />
            </section>

            <p className="mt-3 flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <Thermometer className="h-3 w-3" />
              Times in your time zone.
              {(data.init_time ?? data.gfs_init_time) &&
                ` ${source === "ifs" ? "IFS" : "GFS"} cycle ${(data.init_time ?? data.gfs_init_time)!.slice(0, 13).replace("T", " ")}Z.`}
            </p>
          </>
        )}
      </div>
    </aside>
  );
}
