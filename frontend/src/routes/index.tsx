import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AppHeader } from "@/components/home/AppHeader";
import { HowToPanel } from "@/components/home/HowToPanel";
import { LayerSheet, type SheetPage } from "@/components/home/LayerSheet";
import { SceneNotice } from "@/components/home/SceneNotice";
import { PinnedProfilePanel, type PinTab } from "@/components/home/PinnedProfilePanel";
import { SettingsModal } from "@/components/SettingsModal";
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
import { WrfPanel, type WrfTab } from "@/components/home/WrfPanel";
import { ForecastPanel } from "@/components/home/ForecastPanel";
import { boxAround, surfaceFromGrid, surfaceFromVolume } from "@/lib/fields";
import { DEFAULT_CAMERA } from "@/components/globe/scene";
import type { SliceAxis } from "@/components/globe/types";
import { formatClock, formatDay } from "@/lib/time";
import { startAppWalkthrough } from "@/lib/walkthrough";

const WeatherGlobe = lazy(() => import("@/components/WeatherGlobe"));
const WeatherMap2D = lazy(() => import("@/components/WeatherMap2D"));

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

const MODEL_KEY = "nimbus_forecast_model";
const PREFETCH_AHEAD = 2;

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

  const [index, setIndex] = useState(0);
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
  const [bottomPage, setBottomPage] = useState<SheetPage>(0);

  const [mobilePinTab, setMobilePinTab] = useState<PinTab>("overview");
  const [selectedProfile, setSelectedProfile] = useState<LatLon | null>(null);
  const [location, setLocation] = useState<{ lon: number; lat: number }>({
    lon: 78.96,
    lat: 20.59,
  });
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
    setIndex(0);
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
    setIndex(0);
    setView("3d");
    setWrfOpen(false);
    if (r) frameRun(r);
  };

  // ── Time ─────────────────────────────────────────────────────────────────
  const timeline = useTimeline(forecastModel, run);
  const count = timeline.times.length;
  const safeIndex = Math.min(index, count - 1);
  useEffect(() => {
    if (index !== safeIndex) setIndex(safeIndex);
  }, [index, safeIndex]);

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
    const interval = setInterval(() => setIndex((prev) => (prev + 1) % Math.max(1, count)), 1800);
    return () => clearInterval(interval);
  }, [isPlaying, count]);

  // ── Data ─────────────────────────────────────────────────────────────────
  // Active focal coordinate: pinned point in 2D or active focal coordinate in 3D
  const activeCoord = selectedProfile || location;
  // Wait for the real valid times: the local stand-in list would ask for hours that may not exist.
  const ready = !timeline.isFallback;
  // The daily WRF run (owner's standing location) is used automatically wherever it covers the
  // pin at this time; everywhere else, for every user, GFS (interpolated at the pin) is shown.
  const targetMs = currentTime.getTime();
  const autoRun = useMemo(
    () => pickAutoRun(forecastModel, runs, activeCoord, targetMs),
    [forecastModel, runs, activeCoord, targetMs],
  );
  const dataRun = onWrf ? run : autoRun;
  const dataRunId = onWrf ? wrfId : (autoRun?.id ?? null);
  const useRun = Boolean(dataRunId);

  const profileQ = useQuery({
    ...profileQuery(globalModel, activeCoord, targetISO),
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
    timeline.volumeTimes.has(targetISO) ||
    (globalModel === "ifs" && timeline.volumeTimes.size === 0);
  const gfsVolumeQ = useQuery({
    ...volumeQuery(globalModel, targetISO, box),
    enabled: wantGfsVolume && hasVolumeHour,
  });
  const wantRun = ready && useRun && (view === "3d" || selectedProfile !== null);
  const wrfVolumeQ = useQuery({
    ...wrfVolumeQuery(dataRunId ?? "", targetISO),
    enabled: wantRun,
  });
  // A run has up to three levels: d01 (outermost), d02, d03 (the finest).
  const hasDomain = (d: "d02" | "d03") =>
    dataRun?.levels?.some((l) => l.domain === d) ?? (d === "d02" && Boolean(dataRun?.nest));
  const wrfNestQ = useQuery({
    ...wrfVolumeQuery(dataRunId ?? "", targetISO, "d02"),
    enabled: wantRun && hasDomain("d02"),
  });
  const wrfNest2Q = useQuery({
    ...wrfVolumeQuery(dataRunId ?? "", targetISO, "d03"),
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
    ...gridQuery(globalModel, targetISO, box),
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
    for (let k = 1; k <= PREFETCH_AHEAD; k++) {
      const t = timeline.times[safeIndex + k];
      if (!t) break;
      const iso = t.toISOString();
      if (onWrf) {
        void queryClient.prefetchQuery(wrfVolumeQuery(wrfId ?? "", iso));
        continue;
      }
      void queryClient.prefetchQuery(profileQuery(globalModel, activeCoord, iso));
      if (wantGfsVolume && timeline.volumeTimes.has(iso)) {
        void queryClient.prefetchQuery(volumeQuery(globalModel, iso, box));
      }
    }
  }, [
    queryClient,
    ready,
    timeline.times,
    timeline.volumeTimes,
    safeIndex,
    globalModel,
    onWrf,
    wrfId,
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
            ref={globeRef}
            currentTime={currentTime}
            pointWeather={profile}
            layerToggles={layerToggles}
            heatmapIntensity={heatmapIntensity}
            exaggeration={exaggeration}
            sliceAxis={sliceAxis}
            showDomain={onWrf}
            frame={frame}
            entry={location}
            data={sceneData}
            onFeature={setFeature}
            onLocation={setLocation}
            onOpenSounding={() => setSelectedProfile({ lat: location.lat, lon: location.lon })}
            onCameraMove={(alt, az, t) => {
              setAltitude(alt);
              setAzimuth(az);
              setTilt(t);
            }}
          />
        )}
      </Suspense>

      <div className="atmosphere-vignette pointer-events-none absolute inset-0" />

      <AppHeader
        onOpenForecast={() => {
          setWrfOpen(false);
          setForecastOpen((o) => !o);
        }}
        forecastActive={forecastOpen}
        location={location}
        source={pinSource}
        view={view}
        onReturnTo2D={() => setView("2d")}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SceneNotice message={sceneNotice} />

      {view === "2d" && !selectedProfile && !wrfOpen && !forecastOpen && (
        <HowToPanel onRunTour={handleRunTour} />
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
          stepHours={timeline.stepHours}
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
          onClose={() => setSelectedProfile(null)}
        />
      )}

      {view === "3d" && (
        <LayerSheet
          model={forecastModel}
          runs={runs}
          onModelChange={handleModelChange}
          index={safeIndex}
          count={count}
          stepHours={timeline.stepHours}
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

      {forecastOpen && (
        <ForecastPanel
          point={activeCoord}
          source={forecastModel}
          onClose={() => setForecastOpen(false)}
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

      <SettingsModal
        open={settingsOpen}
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
    </main>
  );
}
