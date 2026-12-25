import { useQuery } from "@tanstack/react-query";
import { nearbyQuery } from "@/lib/api";
import type { LatLon, NearbySpot } from "@/lib/api-types";
import { ALERT_LABELS } from "@/lib/sky-alerts";

const clock = (iso: string) =>
  new Date(Date.parse(iso)).toLocaleString([], {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** Spots within 50 km where a sky event is clearly likelier than at the pin. */
export function NearbySpots({ point, onGo }: { point: LatLon; onGo: (spot: NearbySpot) => void }) {
  const { data } = useQuery(nearbyQuery(point));
  if (!data?.covered) return null; // only WRF runs are fine enough to tell places apart
  return (
    <section className="mb-3 rounded-2xl border border-white/10 bg-white/[0.06] p-3">
      <div className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
        Best spots within {data.radius_km} km
      </div>
      {data.spots.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Nowhere nearby looks clearly better than here in the next 24 hours.
        </p>
      ) : (
        <ul className="mt-1 divide-y divide-white/10">
          {data.spots.map((s) => (
            <li key={s.type} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 text-sm">
                <span className="block font-medium">{ALERT_LABELS[s.type]}</span>
                <span className="block text-xs text-muted-foreground">
                  {Math.max(1, Math.round(s.distance_km))} km {s.direction}, {clock(s.time)}
                </span>
                <span className="block text-[11px] text-muted-foreground">
                  Score {s.score} there, {s.here} here
                </span>
              </span>
              <button
                type="button"
                onClick={() => onGo(s)}
                className="shrink-0 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-medium hover:bg-white/20"
              >
                See it
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
