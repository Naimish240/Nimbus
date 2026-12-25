import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Bell, Loader2, MapPin, Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import type { LatLon } from "@/lib/api-types";
import {
  ALERT_LABELS,
  ALERT_TYPES,
  applyAlertSettings,
  loadAlertSettings,
  SkyAlerts,
  type AlertSettings,
  type AlertStatus,
  type AlertType,
} from "@/lib/sky-alerts";
import {
  loadPlaces,
  MAX_PLACES,
  placeText,
  samePlace,
  savePlaces,
  usePlaces,
  withPlace,
  type SavedPlace,
} from "@/lib/places";

const NOTES: Record<AlertType, string> = {
  rainbow: "About 30 minutes ahead",
  lightning: "About 30 minutes ahead. A forecast, not live strikes",
  sunrise: "The evening before",
  sunset: "About 30 minutes ahead",
  valley_fog: "The evening before. For hills and valleys",
  cloud_sea: "The evening before. For places above the cloud",
  stars: "Before it gets dark. Can come many nights in a row",
};

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourText = (h: number) =>
  new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const whenText = (ms: number) =>
  new Date(ms).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
/** The saved places, and settings for the phone's sky notifications. `mapPlace`: the point in view on the main screen. */
export function SkyAlertsCard({ mapPlace }: { mapPlace: LatLon | undefined }) {
  const [settings, setSettings] = useState<AlertSettings>(loadAlertSettings);
  const [status, setStatus] = useState<AlertStatus | null>(null);
  const places = usePlaces();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const available = Capacitor.isPluginAvailable("SkyAlerts");

  useEffect(() => {
    if (!available) return;
    SkyAlerts.status()
      .then(setStatus)
      .catch(() => undefined);
  }, [available]);

  const save = async (next: AlertSettings) => {
    setSettings(next);
    setBusy(true);
    setProblem(null);
    try {
      setStatus(await applyAlertSettings(next));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const setPlaces = (next: SavedPlace[]) => {
    savePlaces(next);
    if (available) void save(settings);
  };

  const toggle = async (enabled: boolean) => {
    if (!enabled) return save({ ...settings, enabled });
    if (!loadPlaces().some((p) => p.alerts)) {
      if (!mapPlace || places.length > 0)
        return setProblem("Turn alerts on for at least one place first.");
      savePlaces(withPlace([], mapPlace));
    }
    const answer = await SkyAlerts.requestPermissions().catch(() => null);
    if (answer?.notifications !== "granted")
      return setProblem(
        "Notifications are blocked. Allow them for Nimbus in the phone's settings.",
      );
    return save({ ...settings, enabled });
  };

  const quiet = settings.quiet;
  const canAdd =
    mapPlace && places.length < MAX_PLACES && !places.some((p) => samePlace(p, mapPlace));

  return (
    <div className="p-4 sm:p-5 rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg space-y-3">
      <div className="flex items-center justify-between border-b border-white/10 pb-2">
        <div className="flex items-center gap-2">
          <Bell className="h-4 w-4 text-primary" />
          <h3 className="text-xs sm:text-sm font-bold font-mono tracking-wide uppercase text-foreground">
            Places & Sky Alerts
          </h3>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </div>
        {available && (
          <Switch
            checked={settings.enabled}
            onCheckedChange={(v) => void toggle(v)}
            disabled={busy}
            aria-label="Sky alerts"
          />
        )}
      </div>

      <ul className="space-y-2" aria-label="Saved places">
        {places.length === 0 && (
          <li className="text-xs text-muted-foreground">
            No saved places yet. Tap the map, then save that point here.
          </li>
        )}
        {places.map((p, k) => (
          <li key={placeText(p)} className="flex items-center gap-2 text-xs">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <input
                aria-label={`Name of place ${k + 1}`}
                defaultValue={p.name}
                maxLength={24}
                disabled={busy}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (!name) e.target.value = p.name;
                  else if (name !== p.name)
                    setPlaces(places.map((x, n) => (n === k ? { ...x, name } : x)));
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                className="w-full rounded bg-transparent font-semibold text-foreground"
              />
              <span className="block font-mono text-[11px] text-muted-foreground">
                {placeText(p)}
              </span>
            </span>
            {available && (
              <Switch
                checked={p.alerts}
                disabled={busy}
                aria-label={`Alerts for ${p.name}`}
                onCheckedChange={(alerts) =>
                  setPlaces(places.map((x, n) => (n === k ? { ...x, alerts } : x)))
                }
              />
            )}
            <button
              type="button"
              disabled={busy}
              aria-label={`Remove ${p.name}`}
              onClick={() => setPlaces(places.filter((_, n) => n !== k))}
              className="rounded-lg p-2 text-muted-foreground hover:bg-white/10 hover:text-foreground disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
      {canAdd && (
        <button
          type="button"
          disabled={busy}
          onClick={() => setPlaces(withPlace(places, mapPlace))}
          className="rounded-xl border border-white/15 bg-white/10 px-3 py-2 font-mono text-xs text-foreground transition-colors hover:bg-white/20 disabled:opacity-50"
        >
          Save map point ({placeText(mapPlace)})
        </button>
      )}

      {!available ? (
        <p className="border-t border-white/10 pt-2.5 text-xs text-muted-foreground">
          Notifications for these places come from the Nimbus app on your phone.
        </p>
      ) : (
        <>
          <ul className="space-y-2.5 border-t border-white/10 pt-2.5">
            {ALERT_TYPES.map((t) => (
              <li key={t} className="flex items-center justify-between gap-3">
                <span>
                  <span className="block text-xs font-semibold text-foreground">
                    {ALERT_LABELS[t]}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">{NOTES[t]}</span>
                </span>
                <Switch
                  checked={settings.types.includes(t)}
                  disabled={busy}
                  aria-label={ALERT_LABELS[t]}
                  onCheckedChange={(v) =>
                    void save({
                      ...settings,
                      types: ALERT_TYPES.filter((x) => (x === t ? v : settings.types.includes(x))),
                    })
                  }
                />
              </li>
            ))}
            <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5">
              <span className="text-xs font-semibold text-foreground">Quiet hours</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {quiet &&
                  ([0, 1] as const).map((k) => (
                    <select
                      key={k}
                      aria-label={k === 0 ? "Quiet from" : "Quiet until"}
                      value={quiet[k]}
                      disabled={busy}
                      onChange={(e) => {
                        const h = Number(e.target.value);
                        void save({ ...settings, quiet: k === 0 ? [h, quiet[1]] : [quiet[0], h] });
                      }}
                      className="rounded-lg border border-white/20 bg-slate-800 px-2 py-1.5 text-foreground"
                    >
                      {HOURS.map((h) => (
                        <option key={h} value={h}>
                          {hourText(h)}
                        </option>
                      ))}
                    </select>
                  ))}
                <Switch
                  checked={quiet !== null}
                  disabled={busy}
                  aria-label="Quiet hours"
                  onCheckedChange={(v) => void save({ ...settings, quiet: v ? [22, 7] : null })}
                />
              </span>
            </li>
          </ul>

          {settings.enabled && Capacitor.getPlatform() === "android" && (
            <p className="text-xs text-muted-foreground">
              The Horizon widget shows every kind of event at these places. Add it from your home
              screen's widget list.
            </p>
          )}
          {problem && <p className="text-xs text-rose-300">{problem}</p>}
          {settings.enabled && status && (
            <div className="space-y-1.5 rounded-xl border border-white/15 bg-white/[0.06] p-3 text-[11px] text-muted-foreground">
              {status.error ? (
                <p className="text-rose-300">Could not get the forecast: {status.error}</p>
              ) : status.fetchedMs > 0 && !status.covered ? (
                <p className="text-yellow-300">
                  No WRF forecast covers your places now, so there is nothing to alert about.
                </p>
              ) : status.notifications.length === 0 ? (
                <p>Nothing special in the forecast right now.</p>
              ) : null}
              {status.notifications.map((n) => (
                <p key={n.id}>
                  <span className="font-mono text-foreground">{whenText(n.at_ms)}</span> {n.title}
                  <span className="block">{n.body}</span>
                </p>
              ))}
              {status.fetchedMs > 0 && <p>Last checked {whenText(status.fetchedMs)}.</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
