import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Capacitor } from "@capacitor/core";
import { AppHeader } from "@/components/home/AppHeader";
import { HowToPanel } from "@/components/home/HowToPanel";
import { LayerSheet, type SheetPage } from "@/components/home/LayerSheet";
import { SceneNotice } from "@/components/home/SceneNotice";
import { PinnedProfilePanel, type PinTab } from "@/components/home/PinnedProfilePanel";
import { SettingsModal } from "@/components/SettingsModal";
import { PlacesSheet } from "@/components/PlacesSheet";
import type { PlaceDraft } from "@/components/AddPlace";
import type { LayerToggles, WeatherFeature, WeatherGlobeHandle } from "@/components/WeatherGlobe";
import { useTimeline } from "@/hooks/use-timeline";
import { gridQuery, profileQuery, volumeQuery, wrfRunsQuery, wrfVolumeQuery } from "@/lib/api";

import type { ForecastModel, LatLon, WrfRun } from "@/lib/api-types";
import { profileFromVolume } from "@/lib/profile-from-volume";
import {
  insideBbox,
  globalModelOf,
  isWrf,
  parseSource,
  pickAutoRun,
  runDxAt,
  validRuns,
  wrfRunId,
  wrfSource,
  type Source,
} from "@/lib/sources";
import { assignRunColors } from "@/lib/run-colors";
import { fmtDx, fmtSize, framingRange, runName, type WrfDraft } from "@/lib/wrf";
import { useWrfPlan } from "@/hooks/use-wrf-plan";
import type { WrfTab } from "@/components/home/WrfPanel";
import { StepSlider } from "@/components/home/StepSlider";
import { solarPosition } from "@/lib/sun";
import { boxAround, surfaceFromGrid, surfaceFromVolume } from "@/lib/fields";
import { DEFAULT_CAMERA } from "@/components/globe/scene";
import type { SliceAxis } from "@/components/globe/types";
import { formatClock, formatDay, nearestIndex, stepOffsets } from "@/lib/time";
import { SkyAlerts, syncAlerts } from "@/lib/sky-alerts";
import { loadPlaces } from "@/lib/places";
import { startAppWalkthrough } from "@/lib/walkthrough";
import { isLite } from "@/lib/device-tier";

// Memoised: a camera slider re-renders this whole screen on every step, and the globe need not.
const WeatherGlobe = lazy(() =>
  import("@/components/WeatherGlobe").then((m) => ({ default: memo(m.default) })),
);
const WeatherMap2D = lazy(() => import("@/components/WeatherMap2D"));
// Panels that are closed at start, loaded when first opened.
const WrfPanel = lazy(() =>
  import("@/components/home/WrfPanel").then((m) => ({ default: m.WrfPanel })),
);
const AddPlace = lazy(() => import("@/components/AddPlace").then((m) => ({ default: m.AddPlace })));
const ForecastPanel = lazy(() =>
  import("@/components/home/ForecastPanel").then((m) => ({ default: m.ForecastPanel })),
);

export const Route = createFileRoute("/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tour?: boolean | undefined; settings?: boolean | undefined } => ({
    tour: search["tour"] === true || search["tour"] === "true" ? true : undefined,
    settings: search["settings"] === true || search["settings"] === "true" ? true : undefined,
  }),
  ssr: false,
  head: () => ({
    meta: [
      { title: "Nimbus - 3D Atmospheric Weather" },
      {
        name: "description",
        content:
          "Explore high-fidelity 3D atmospheric weather, volumetric clouds, precipitation radar heatmaps, and wind vectors.",
      },
    ],
  }),
  component: AtmosphericFinder,
});

/** Where the map opens. */
const START: LatLon = { lat: 20.59, lon: 78.96 };

const MODEL_KEY = "nimbus_forecast_model";
// A low-end phone decodes and holds less: one step ahead, and passed steps are let go sooner.
const PREFETCH_AHEAD = isLite() ? 1 : 2;
/** How long an unused 3D volume stays in memory (a WRF step can be tens of megabytes). */
const VOLUME_GC_MS = (isLite() ? 1 : 10) * 60_000;

function loadModel(): Source {
  try {
    return parseSource(localStorage.getItem(MODEL_KEY));
  } catch {
    return "auto";
  }
}

/** Show a toast while `error` is set, and clear it when the error goes away. */
function useErrorToast(id: string, title: string, error: Error | null) {
  useEffect(() => {
    if (error) toast.error(title, { id, description: error.message, duration: Infinity });
    else toast.dismiss(id);
  }, [id, title, error]);
}

function AtmosphericFinder() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const searchParams = Route.useSearch() as { tour?: boolean; settings?: boolean };
  const [settingsOpen, setSettingsOpen] = useState(Boolean(searchParams?.settings));
  useEffect(() => {
    if (searchParams?.settings) setSettingsOpen(true);
  }, [searchParams?.settings]);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
    if (searchParams?.settings) {
      navigate({ to: "/", search: (prev) => ({ ...prev, settings: undefined }), replace: true });
    }
  }, [navigate, searchParams?.settings]);

  /** The chosen valid time (ms); null is the first step, "Now". A time rather than an index, so the
   *  choice survives a change of the timeline (another place, a run that ended). */
  const [selectedMs, setSelectedMs] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [, setFeature] = useState<WeatherFeature | null>(null);

  // Mutually exclusive scalar heatmaps: only one of rain, temp, or humidity can be active
  const [layerToggles, setLayerToggles] = useState<LayerToggles>({
    clouds: true,
    rain: true,
    temp: false,
    humidity: false,
    wind: true,
    slice: false,
    roads: false,
  });
  const [heatmapIntensity, setHeatmapIntensity] = useState(0.6);

  const [altitude, setAltitude] = useState(DEFAULT_CAMERA.range);
  const [azimuth, setAzimuth] = useState(DEFAULT_CAMERA.headingDeg);
  const [tilt, setTilt] = useState(DEFAULT_CAMERA.pitchDeg);
  const [exaggeration, setExaggeration] = useState(1);
  const [sliceAxis, setSliceAxis] = useState<SliceAxis>("we");
  const [view, setView] = useState<"2d" | "3d">("2d");
  /** Looking around from the ground at the pin (3D), facing this way at first. */
  const [stand, setStand] = useState<{ heading: number } | null>(null);
  /** Raised to rebuild an open 3D view at another place. */
  const [globeKey, setGlobeKey] = useState(0);
  const [bottomPage, setBottomPage] = useState<SheetPage>(0);

  const [mobilePinTab, setMobilePinTab] = useState<PinTab>("overview");
  const [selectedProfile, setSelectedProfile] = useState<LatLon | null>(null);
  const [location, setLocation] = useState<LatLon>(START);
  const [forecastModel, setForecastModel] = useState<Source>(loadModel);
  const [wrfOpen, setWrfOpen] = useState(false);
  const [wrfTab, setWrfTab] = useState<WrfTab>("daily");
  const [forecastOpen, setForecastOpen] = useState(false);
  const [wrfDraft, setWrfDraft] = useState<WrfDraft | null>(null);
  const {
    plan: wrfPlan,
    loading: wrfPlanLoading,
    error: wrfPlanError,
  } = useWrfPlan(wrfOpen ? wrfDraft : null);
  const [frame, setFrame] = useState<{ range: number; nonce: number } | null>(null);

  const globeRef = useRef<WeatherGlobeHandle>(null);

  // ── Sources: GFS, IFS, or a completed WRF run ───────────────────────────
  const runsQ = useQuery(wrfRunsQuery());
  // Runs past their end are hidden at once (the server deletes them within 15 minutes).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const runs = useMemo(() => validRuns(runsQ.data ?? [], nowMs), [runsQ.data, nowMs]);
  // Colours from the whole list (as the Runs tab does), so a run has the same colour everywhere.
  const runColors = useMemo(() => assignRunColors(runsQ.data ?? []), [runsQ.data]);
  const runOutlines = useMemo(
    () =>
      runs.map((r) => ({
        id: r.id,
        name: runName(r),
        color: runColors.get(r.id),
        bbox: r.bbox,
        // Every inner level (older servers only report the first one, as `nest`).
        inner: r.levels?.length
          ? r.levels.slice(1).map((l) => l.bbox)
          : r.nest
            ? [r.nest.bbox]
            : [],
      })),
    [runs, runColors],
  );
  const onWrf = isWrf(forecastModel);
  const wrfId = onWrf ? wrfRunId(forecastModel) : null;
  const run: WrfRun | undefined = runs.find((r) => r.id === wrfId);
  const globalModel: ForecastModel = globalModelOf(forecastModel);
  useEffect(() => {
    // The selected run expired or was deleted: fall back to Auto.
    if (onWrf && runsQ.isSuccess && !run) setForecastModel("auto");
  }, [onWrf, runsQ.isSuccess, run]);

  /** Point the camera at a run's domain and fit it in view. */
  const frameRun = useCallback((r: WrfRun) => {
    if (r.center_lat === null || r.center_lon === null) return;
    setLocation({ lat: r.center_lat, lon: r.center_lon });
    const sideKm = ((r.grid_dx_m ?? 9000) / 1000) * (r.e_we ?? 100);
    setFrame({ range: framingRange(sideKm), nonce: Date.now() });
  }, []);

  const handleModelChange = (model: Source) => {
    setForecastModel(model);
    setSelectedMs(null);
    if (isWrf(model)) {
      const r = runs.find((x) => x.id === wrfRunId(model));
      if (r) frameRun(r);
      return;
    }
    try {
      localStorage.setItem(MODEL_KEY, model);
    } catch {
      /* storage unavailable */
    }
  };

  const openRun = (runId: string) => {
    const r = runs.find((x) => x.id === runId);
    setForecastModel(wrfSource(runId));
    setSelectedMs(null);
    setView("3d");
    setWrfOpen(false);
    if (r) frameRun(r);
  };

  // ── Time ─────────────────────────────────────────────────────────────────
  // Active focal coordinate: pinned point in 2D or active focal coordinate in 3D
  const activeCoord = selectedProfile || location;
  // On Auto, the steps between GFS hours come from the runs that cover the place. Joined to a string
  // so that an unchanged list keeps the timeline.
  const autoTimesKey =
    forecastModel === "auto"
      ? runs
          .filter((r) => r.bbox !== undefined && insideBbox(r.bbox, activeCoord))
          .flatMap((r) => r.valid_times ?? [])
          .join()
      : "";
  const autoTimes = useMemo(() => (autoTimesKey ? autoTimesKey.split(",") : []), [autoTimesKey]);
  const timeline = useTimeline(forecastModel, run, autoTimes);
  const count = timeline.times.length;
  const safeIndex = selectedMs === null ? 0 : nearestIndex(timeline.times, selectedMs);
  const offsets = useMemo(() => stepOffsets(timeline.times), [timeline.times]);
  const setIndex = useCallback(
    (i: number) => setSelectedMs(i <= 0 ? null : (timeline.times[i]?.getTime() ?? null)),
    [timeline.times],
  );

  const currentTime = useMemo(
    () => timeline.times[safeIndex] ?? timeline.times[0] ?? new Date(),
    [timeline.times, safeIndex],
  );
  const hour = Math.round(
    (currentTime.getTime() - (timeline.times[0]?.getTime() ?? 0)) / 3_600_000,
  );
  const targetISO = currentTime.toISOString();

  useEffect(() => {
    if (!isPlaying) return;
    const id = setTimeout(() => setIndex((safeIndex + 1) % Math.max(1, count)), 1800);
    return () => clearTimeout(id);
  }, [isPlaying, count, safeIndex, setIndex]);

  // ── Sky alerts ───────────────────────────────────────────────────────────
  /** Show a place at a moment in 3D: standing there, facing `heading`, or from above when null. */
  const openMoment = useCallback((p: LatLon, timeMs: number, heading: number | null) => {
    setSettingsOpen(false);
    setForecastOpen(false);
    setWrfOpen(false);
    setIsPlaying(false);
    setForecastModel("auto");
    setSelectedProfile(null);
    setLocation({ lat: p.lat, lon: p.lon });
    setSelectedMs(timeMs);
    setStand(heading === null ? null : { heading });
    setGlobeKey((k) => k + 1);
    setView("3d");
  }, []);
  // A tapped notification opens its place and moment, looking at the event. Storms are shown from above.
  useEffect(() => {
    if (!Capacitor.isPluginAvailable("SkyAlerts")) return;
    syncAlerts().catch(() => undefined);
    const listener = SkyAlerts.addListener("alertOpened", (a) => {
      if (a.type === "forecast") {
        setSettingsOpen(false);
        setWrfOpen(false);
        setSelectedProfile(null);
        setLocation({ lat: a.lat, lon: a.lon });
        setForecastOpen(true);
        return;
      }
      openMoment(a, a.time_ms, a.type === "lightning" ? null : (a.look_deg ?? 0));
    });
    return () => void listener.then((l) => l.remove());
  }, [openMoment]);

  // ── Saved places ─────────────────────────────────────────────────────────
  const [placesOpen, setPlacesOpen] = useState(false);
  const [placeDraft, setPlaceDraft] = useState<PlaceDraft | null>(null);
  const [placeProblem, setPlaceProblem] = useState<string | null>(null);
  const openPlaces = () => {
    setPlaceProblem(null);
    setPlacesOpen(true);
  };
  const closePlaces = useCallback(() => setPlacesOpen(false), []);
  const closeDraft = useCallback(() => setPlaceDraft(null), []);
  /** Open the map to move saved place `index`, or to add one, starting from what is on screen. */
  const editPlace = (index?: number) => {
    const saved = index === undefined ? undefined : loadPlaces()[index];
    if (saved) return setPlaceDraft({ at: saved, edit: index });
    // Where the app starts is nobody's choice: show the country, not a field in the middle of it.
    const untouched = activeCoord.lat === START.lat && activeCoord.lon === START.lon;
    setPlaceDraft({ at: activeCoord, zoom: untouched ? 5 : 12 });
  };
  const covered = useMemo(
    () => (runsQ.isSuccess ? runs.map((r) => r.bbox) : undefined),
    [runsQ.isSuccess, runs],
  );

  // ── Data ─────────────────────────────────────────────────────────────────
  // Wait for the real valid times: the local stand-in list would ask for hours that may not exist.
  const ready = !timeline.isFallback;
  // The daily WRF run (owner's standing location) is used automatically wherever it covers the
  // pin at this time; everywhere else, for every user, GFS (interpolated at the pin) is shown.
  const targetMs = currentTime.getTime();
  // GFS / IFS data for a WRF step between their hours: their nearest valid time.
  const globalISO = (
    timeline.globalTimes[nearestIndex(timeline.globalTimes, targetMs)] ?? currentTime
  ).toISOString();
  const autoRun = useMemo(
    () => pickAutoRun(forecastModel, runs, activeCoord, targetMs),
    [forecastModel, runs, activeCoord, targetMs],
  );
  const dataRun = onWrf ? run : autoRun;
  const dataRunId = onWrf ? wrfId : (autoRun?.id ?? null);
  const useRun = Boolean(dataRunId);

  const profileQ = useQuery({
    ...profileQuery(globalModel, activeCoord, globalISO),
    enabled: ready && !onWrf,
  });

  // 3D data. GFS is the outer volume (clouds to the horizon); a WRF run's domain and its ~2 km
  // nest are drawn inside it where they cover. When a WRF run is selected explicitly, its own
  // domain is the outer volume. Surface heatmaps come from the outer volume, or from a surface grid
  // where there is no volume. A WRF profile is read from its volume column (the nest inside it).
  const box = useMemo(
    () => boxAround(activeCoord.lat, activeCoord.lon),
    [activeCoord.lat, activeCoord.lon],
  );
  const wantGfsVolume = ready && view === "3d" && !onWrf;
  // IFS: its /times may not list volume hours (the volume is built on demand), so ask for every hour.
  const hasVolumeHour =
    onWrf ||
    timeline.volumeTimes.has(globalISO) ||
    (globalModel === "ifs" && timeline.volumeTimes.size === 0);
  const gfsVolumeQ = useQuery({
    ...volumeQuery(globalModel, globalISO, box),
    gcTime: VOLUME_GC_MS,
    enabled: wantGfsVolume && hasVolumeHour,
  });
  const wantRun = ready && useRun && (view === "3d" || selectedProfile !== null);
  const wrfVolumeQ = useQuery({
    ...wrfVolumeQuery(dataRunId ?? "", targetISO),
    gcTime: VOLUME_GC_MS,
    enabled: wantRun,
  });
  // A run has up to three levels: d01 (outermost), d02, d03 (the finest).
  const hasDomain = (d: "d02" | "d03") =>
    dataRun?.levels?.some((l) => l.domain === d) ?? (d === "d02" && Boolean(dataRun?.nest));
  const wrfNestQ = useQuery({
    ...wrfVolumeQuery(dataRunId ?? "", targetISO, "d02"),
    gcTime: VOLUME_GC_MS,
    enabled: wantRun && hasDomain("d02"),
  });
  const wrfNest2Q = useQuery({
    ...wrfVolumeQuery(dataRunId ?? "", targetISO, "d03"),
    gcTime: VOLUME_GC_MS,
    enabled: wantRun && hasDomain("d03"),
  });
  const gfsVolume = wantGfsVolume && hasVolumeHour ? (gfsVolumeQ.data ?? null) : null;
  // The run's loaded volumes, outermost first. Layers take one volume and two nests, filled in order.
  const runStack = useMemo(
    () =>
      useRun && view === "3d"
        ? [wrfVolumeQ.data, wrfNestQ.data, wrfNest2Q.data].filter((v): v is NonNullable<typeof v> =>
            Boolean(v),
          )
        : [],
    [useRun, view, wrfVolumeQ.data, wrfNestQ.data, wrfNest2Q.data],
  );
  // Under a GFS volume only two nests fit: with three levels the outermost (about GFS's own
  // resolution) is dropped, so the finest two are drawn.
  const nests = gfsVolume ? runStack.slice(-2) : runStack.slice(1, 3);
  const volumeQ = onWrf ? wrfVolumeQ : gfsVolumeQ;
  const volume = gfsVolume ?? runStack[0] ?? null;
  const volumeNest = nests[0] ?? null;
  const volumeNest2 = nests[1] ?? null;
  const gridQ = useQuery({
    ...gridQuery(globalModel, globalISO, box),
    enabled: ready && view === "3d" && !onWrf && !volume && !gfsVolumeQ.isPending,
  });
  // The profile and the header come from the finest level that covers the pin (d03 > d02 > d01).
  const pinLevel = useMemo(() => {
    const cands = [
      { domain: "d03", vol: wrfNest2Q.data },
      { domain: "d02", vol: wrfNestQ.data },
      { domain: "d01", vol: wrfVolumeQ.data },
    ];
    return (
      cands.find((c) => c.vol && insideBbox(c.vol.header.grid.bbox, activeCoord)) ??
      cands.find((c) => c.domain === "d01" && c.vol)
    );
  }, [wrfNest2Q.data, wrfNestQ.data, wrfVolumeQ.data, activeCoord]);
  const profile = useMemo(() => {
    if (useRun && pinLevel?.vol) return profileFromVolume(pinLevel.vol, activeCoord);
    return onWrf ? undefined : profileQ.data;
  }, [useRun, onWrf, pinLevel, profileQ.data, activeCoord]);
  const profileError = onWrf ? wrfVolumeQ.error : profileQ.error;
  const surface = useMemo(() => {
    if (volume) return surfaceFromVolume(volume);
    return gridQ.data ? surfaceFromGrid(gridQ.data) : null;
  }, [volume, gridQ.data]);
  const sceneData = useMemo(
    () => ({ volume, surface, volumeNest, volumeNest2 }),
    [volume, surface, volumeNest, volumeNest2],
  );
  /** Which forecast the pin shows, for the header line. */
  const pinDx = pinLevel
    ? (dataRun?.levels?.find((l) => l.domain === pinLevel.domain)?.dx_m ??
      (pinLevel.domain === "d01" ? dataRun?.grid_dx_m : null) ??
      (dataRun ? runDxAt(dataRun, activeCoord) : null))
    : null;
  const pinSource = useRun
    ? `WRF ${pinDx ? fmtDx(Math.round(pinDx / 100) * 100) : ""}${autoRun ? ` · ${runName(autoRun)}` : ""}`.replace(
        "WRF  ",
        "WRF ",
      )
    : globalModel.toUpperCase();

  const sceneNotice =
    view !== "3d"
      ? null
      : onWrf
        ? wrfVolumeQ.error
          ? `${wrfVolumeQ.error.message}.`
          : null
        : !hasVolumeHour
          ? "No 3D data for this hour. Showing surface fields only."
          : gfsVolumeQ.error
            ? `${gfsVolumeQ.error.message}. Showing surface fields only.`
            : globalModel === "ifs" && !useRun
              ? "IFS 3D clouds are estimated from humidity"
              : null;

  // Fetch the next steps ahead of the playhead so playback does not stall on every frame.
  useEffect(() => {
    if (!ready) return;
    const prefetch = () => {
      for (let k = 1; k <= PREFETCH_AHEAD; k++) {
        const t = timeline.times[safeIndex + k];
        if (!t) break;
        const iso = t.toISOString();
        if (wantRun && dataRun?.valid_times?.some((v) => Date.parse(v) === t.getTime())) {
          for (const l of dataRun.levels ?? [{ domain: "d01" }]) {
            void queryClient.prefetchQuery({
              ...wrfVolumeQuery(dataRun.id, iso, l.domain as "d01" | "d02" | "d03"),
              gcTime: VOLUME_GC_MS,
            });
          }
        }
        if (onWrf) continue;
        const global =
          timeline.globalTimes[nearestIndex(timeline.globalTimes, t.getTime())]?.toISOString() ??
          iso;
        void queryClient.prefetchQuery(profileQuery(globalModel, activeCoord, global));
        if (wantGfsVolume && timeline.volumeTimes.has(global)) {
          void queryClient.prefetchQuery({
            ...volumeQuery(globalModel, global, box),
            gcTime: VOLUME_GC_MS,
          });
        }
      }
    };
    const timer = setTimeout(prefetch, 300);
    return () => clearTimeout(timer);
  }, [
    queryClient,
    ready,
    timeline.times,
    timeline.globalTimes,
    timeline.volumeTimes,
    safeIndex,
    globalModel,
    onWrf,
    wantRun,
    dataRun,
    activeCoord,
    wantGfsVolume,
    box,
  ]);

  useErrorToast("times-error", "Forecast times unavailable", timeline.error);
  useErrorToast("profile-error", "Point forecast unavailable", profileError);
  useErrorToast(
    "grid-error",
    "Surface forecast unavailable",
    view === "3d" && !onWrf ? gridQ.error : null,
  );

  // ── Tour ─────────────────────────────────────────────────────────────────
  const handleRunTour = useCallback(() => {
    startAppWalkthrough({
      onOpenPin: () => {
        setSelectedProfile({ lat: 20.59, lon: 78.96 });
        setMobilePinTab("overview");
      },
      onShowOverview: () => setMobilePinTab("overview"),
      onShowSoundingChart: () => setMobilePinTab("chart"),
      onLaunch3D: () => {
        setLocation({ lat: 20.59, lon: 78.96 });
        setView("3d");
        setSelectedProfile(null);
      },
      onShowTimeline: () => setBottomPage(0),
      onShowLayers: () => setBottomPage(2),
      onReturnTo2D: () => {
        setView("2d");
        setSelectedProfile(null);
      },
    });
  }, []);

  // Launch walkthrough tour if query param ?tour=true is set
  useEffect(() => {
    if (!searchParams?.tour) return;
    const timer = setTimeout(handleRunTour, 700);
    return () => clearTimeout(timer);
  }, [searchParams, handleRunTour]);

  // ── Layers ───────────────────────────────────────────────────────────────
  const toggleLayer = (key: keyof LayerToggles) => {
    setLayerToggles((prev) => {
      if (key === "rain" || key === "temp" || key === "humidity") {
        const turningOn = !prev[key];
        return {
          ...prev,
          rain: key === "rain" ? turningOn : turningOn ? false : prev.rain,
          temp: key === "temp" ? turningOn : turningOn ? false : prev.temp,
          humidity: key === "humidity" ? turningOn : turningOn ? false : prev.humidity,
        };
      }
      return { ...prev, [key]: !prev[key] };
    });
  };

  // The controls repaint first and the scene follows: rebuilding the 3D layers is slow on a phone,
  // and a drag skips the values it has already left behind.
  const sceneTime = useDeferredValue(currentTime);
  const sceneProfile = useDeferredValue(profile);
  const sceneVolumes = useDeferredValue(sceneData);
  const sceneExaggeration = useDeferredValue(exaggeration);
  const sceneIntensity = useDeferredValue(heatmapIntensity);
  const sceneLayers = useDeferredValue(layerToggles);
  const openSounding = useCallback(
    () => setSelectedProfile({ lat: location.lat, lon: location.lon }),
    [location.lat, location.lon],
  );
  const onCameraMove = useCallback((alt: number, az: number, t: number) => {
    setAltitude(alt);
    setAzimuth(az);
    setTilt(t);
  }, []);

  // From the ground only the sky counts: no heatmap, arrows or slice, and nothing stretched.
  const sceneToggles = useMemo<LayerToggles>(
    () =>
      stand
        ? {
            ...sceneLayers,
            clouds: true,
            rain: true,
            temp: false,
            humidity: false,
            wind: false,
            slice: false,
          }
        : sceneLayers,
    [stand, sceneLayers],
  );
  const toggleStand = () => {
    if (stand) return setStand(null);
    // Face the sunrise or sunset while the sun is low, else the way the camera looks.
    const sun = solarPosition(location.lat, location.lon, currentTime);
    setStand({ heading: Math.abs(sun.elevation) < 10 ? sun.azimuth : azimuth });
  };
  const returnTo2D = () => {
    setStand(null);
    setView("2d");
  };

  const timeText = useMemo(() => formatClock(currentTime), [currentTime]);
  const dateText = useMemo(() => formatDay(currentTime), [currentTime]);
  const dataError = volumeQ.error ?? gridQ.error ?? profileError ?? null;

  return (
    <main className="relative h-[100dvh] w-screen overflow-hidden bg-background font-sans text-foreground select-none">
      <Suspense fallback={<div className="absolute inset-0 bg-background" />}>
        {view === "2d" ? (
          <div id="tour-2d-map" className="h-full w-full">
            <WeatherMap2D
              center={location}
              runs={runOutlines}
              domain={
                wrfOpen && wrfDraft
                  ? {
                      lat: wrfDraft.lat,
                      lon: wrfDraft.lon,
                      // Every level of the plan, outermost first; before the plan arrives, just
                      // the area asked for.
                      levels: wrfPlan?.domains.length
                        ? wrfPlan.domains.map((d) => ({
                            sizeKm: d.size_km,
                            label: `${fmtDx(d.dx_m)} · ${fmtSize(d.size_km)}`,
                          }))
                        : [
                            {
                              sizeKm: wrfDraft.sizeKm,
                              label: `${fmtDx(wrfDraft.targetDxM)} · ${fmtSize(wrfDraft.sizeKm)}`,
                            },
                          ],
                    }
                  : null
              }
              onDomainMove={(c) => setWrfDraft((d) => (d ? { ...d, lat: c.lat, lon: c.lon } : d))}
              selectedProfile={selectedProfile}
              onDropPoint={(pt) => {
                setLocation(pt);
                setView("3d");
              }}
              onMapClick={(point) => {
                setLocation(point);
                setSelectedProfile(point);
              }}
            />
          </div>
        ) : (
          <WeatherGlobe
            key={globeKey}
            ref={globeRef}
            currentTime={sceneTime}
            pointWeather={sceneProfile}
            layerToggles={sceneToggles}
            heatmapIntensity={stand ? 0 : sceneIntensity}
            exaggeration={stand ? 1 : sceneExaggeration}
            stand={stand}
            sliceAxis={sliceAxis}
            showDomain={onWrf && !stand}
            frame={frame}
            entry={location}
            data={sceneVolumes}
            onFeature={setFeature}
            onLocation={setLocation}
            onOpenSounding={openSounding}
            onCameraMove={onCameraMove}
          />
        )}
      </Suspense>

      <div className="atmosphere-vignette pointer-events-none absolute inset-0" />

      <AppHeader
        onOpenForecast={() => {
          setWrfOpen(false);
          setForecastOpen((o) => !o);
        }}
        onOpenPlaces={openPlaces}
        forecastActive={forecastOpen}
        location={location}
        source={pinSource}
        view={view}
        onReturnTo2D={returnTo2D}
        standing={stand !== null}
        onStand={toggleStand}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SceneNotice message={sceneNotice} />

      {view === "2d" && !selectedProfile && !wrfOpen && !forecastOpen && (
        <HowToPanel onRunTour={handleRunTour} onOpenPlaces={openPlaces} />
      )}

      {selectedProfile && (
        <PinnedProfilePanel
          point={selectedProfile}
          view={view}
          profile={profile}
          error={profileError}
          model={useRun ? "wrf" : globalModel}
          mobileTab={mobilePinTab}
          index={safeIndex}
          count={count}
          offsets={offsets}
          isPlaying={isPlaying}
          timeText={timeText}
          dateText={dateText}
          onTabChange={setMobilePinTab}
          onIndexChange={setIndex}
          onTogglePlay={() => setIsPlaying(!isPlaying)}
          onLaunch3D={(pt) => {
            setLocation({ lat: pt.lat, lon: pt.lon });
            setView("3d");
            setSelectedProfile(null);
          }}
          onSavePlace={(at) => setPlaceDraft({ at })}
          onClose={() => setSelectedProfile(null)}
        />
      )}

      {view === "3d" && stand && (
        <div className="glass-pill absolute inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 mx-auto max-w-xl px-4 py-3">
          <p className="mb-2 text-center text-xs text-foreground">
            <span className="font-semibold">{timeText}</span>{" "}
            <span className="text-muted-foreground">{dateText}</span>
          </p>
          <StepSlider
            variant="sheet"
            index={safeIndex}
            count={count}
            offsets={offsets}
            onChange={setIndex}
          />
        </div>
      )}

      {view === "3d" && !stand && (
        <LayerSheet
          model={forecastModel}
          runs={runs}
          onModelChange={handleModelChange}
          index={safeIndex}
          count={count}
          offsets={offsets}
          timeText={timeText}
          dateText={dateText}
          onIndexChange={setIndex}
          initTime={volume?.header.init_time ?? gridQ.data?.init_time ?? profile?.init_time}
          validTime={volume?.header.valid_time ?? gridQ.data?.valid_time ?? profile?.valid_time}
          dataError={dataError}
          exaggeration={exaggeration}
          onExaggeration={(v) => setExaggeration(v)}
          sliceAxis={sliceAxis}
          onSliceAxis={setSliceAxis}
          hasVolume={volume !== null}
          altitude={altitude}
          azimuth={azimuth}
          tilt={tilt}
          onAltitude={(v) => {
            setAltitude(v);
            globeRef.current?.setAltitude(v);
          }}
          onAzimuth={(v) => {
            setAzimuth(v);
            globeRef.current?.setAzimuth(v);
          }}
          onTilt={(v) => {
            setTilt(v);
            globeRef.current?.setTilt(v);
          }}
          layerToggles={layerToggles}
          heatmapIntensity={heatmapIntensity}
          onToggleLayer={toggleLayer}
          onIntensity={setHeatmapIntensity}
          page={bottomPage}
          onPage={setBottomPage}
        />
      )}

      <Suspense>
        {forecastOpen && (
          <ForecastPanel
            point={activeCoord}
            source={forecastModel}
            onClose={() => setForecastOpen(false)}
            onPlace={(p) => {
              setLocation(p);
              setSelectedProfile(null);
              if (view === "3d") setGlobeKey((k) => k + 1);
            }}
            onSavePlace={(at) => setPlaceDraft({ at })}
            onSpot={(s) => {
              const at = Date.parse(s.time);
              const sun = solarPosition(s.lat, s.lon, new Date(at));
              openMoment(s, at, s.type === "rainbow" ? sun.antisolarAzimuth : sun.azimuth);
            }}
          />
        )}

        {wrfOpen && (
          <WrfPanel
            tab={wrfTab}
            onTab={setWrfTab}
            draft={wrfDraft}
            onDraft={setWrfDraft}
            plan={wrfPlan}
            planLoading={wrfPlanLoading}
            planError={wrfPlanError}
            pinned={location}
            view={view}
            onShowMap={() => setView("2d")}
            onOpenRun={openRun}
            onClose={() => setWrfOpen(false)}
          />
        )}
      </Suspense>

      <SettingsModal
        open={settingsOpen}
        onEditPlace={(k) => {
          handleCloseSettings();
          openPlaces();
          editPlace(k);
        }}
        onClose={handleCloseSettings}
        onOpenWrf={(tab) => {
          setForecastOpen(false);
          setWrfTab(tab ?? "daily");
          setWrfOpen(true);
        }}
        onStartTour={() => {
          handleCloseSettings();
          handleRunTour();
        }}
        forecastModel={onWrf ? loadModel() : forecastModel}
        onForecastModelChange={(model) => handleModelChange(parseSource(model))}
      />

      {placesOpen && !placeDraft && (
        <PlacesSheet onClose={closePlaces} onEditPlace={editPlace} problem={placeProblem} />
      )}
      <Suspense>
        {placeDraft && (
          <AddPlace
            draft={placeDraft}
            covered={covered}
            onClose={closeDraft}
            onSaved={(problem) => {
              setPlaceProblem(problem);
              setPlaceDraft(null);
              setPlacesOpen(true);
            }}
          />
        )}
      </Suspense>
    </main>
  );
}
