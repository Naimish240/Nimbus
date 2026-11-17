import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import {
  cancelWrfJob,
  setDailyLocation,
  type DailyOptions,
  submitWrfRun,
  wrfDailyQuery,
  wrfEstimateQuery,
  wrfJobsQuery,
  wrfLimitsQuery,
  wrfLogsQuery,
  wrfRunsQuery,
} from "@/lib/api";
import type {
  WrfDaily,
  WrfDailyLocation,
  WrfJob,
  WrfProjection,
  WrfRun,
  WrfSeed,
  WrfStatus,
} from "@/lib/api-types";
import {
  defaultDraft,
  dxChoices,
  extentKm,
  fmtLatLon,
  hourChoices,
  localTime,
  maxSide,
  PHYSICS_CHOICES,
  PROJECTION_CHOICES,
  projectionHint,
  recentCycles,
  seedName,
  runAreaKm,
  runName,
  SEED_CHOICES,
  toSubmit,
  type WrfDraft,
} from "@/lib/wrf";
import { StatusView } from "@/components/home/StatusView";

const PW_KEY = "nimbus_wrf_password";

/** The WRF password lives only as long as the tab (sessionStorage), never in localStorage. */
function usePassword() {
  const [pw, setPw] = useState(() => {
    try {
      return sessionStorage.getItem(PW_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const update = (v: string) => {
    setPw(v);
    try {
      sessionStorage.setItem(PW_KEY, v);
    } catch {
      /* storage unavailable */
    }
  };
  return [pw, update] as const;
}

const STATUS_STYLE: Record<WrfStatus, string> = {
  QUEUED: "bg-white/10 text-white/70",
  RUNNING: "bg-sky-500/25 text-sky-200 border border-sky-400/40",
  COMPLETED: "bg-emerald-500/25 text-emerald-200 border border-emerald-400/40",
  FAILED: "bg-red-500/25 text-red-200 border border-red-400/40",
  CANCELLED: "bg-yellow-500/20 text-yellow-200 border border-yellow-400/30",
  EXPIRED: "bg-white/10 text-white/50",
};

const FIELD =
  "w-full rounded-lg border border-white/15 bg-white/[0.07] px-2 py-1.5 font-mono text-xs text-foreground outline-none focus:border-primary/60";
const LABEL = "font-mono text-[10px] uppercase tracking-widest text-muted-foreground";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className={LABEL}>{label}</span>
      {children}
    </label>
  );
}

function SeedSelect({ value, onChange }: { value: WrfSeed; onChange: (v: WrfSeed) => void }) {
  return (
    <Field label="Seed model">
      <select className={FIELD} value={value} onChange={(e) => onChange(e.target.value as WrfSeed)}>
        {SEED_CHOICES.map((c) => (
          <option key={c.id} value={c.id} disabled={!c.enabled}>
            {c.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

function ProjectionSelect({
  value,
  onChange,
}: {
  value: WrfProjection;
  onChange: (v: WrfProjection) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Field label="Projection">
        <select
          className={FIELD}
          value={value}
          onChange={(e) => onChange(e.target.value as WrfProjection)}
        >
          {PROJECTION_CHOICES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      <p className="font-mono text-[10px] text-muted-foreground">{projectionHint(value)}</p>
    </div>
  );
}

function JobLogs({ job }: { job: WrfJob }) {
  const active = job.status === "RUNNING" || job.status === "QUEUED";
  const logs = useQuery(wrfLogsQuery(job.id, active));
  const lines = logs.data?.lines ?? [];
  return (
    <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-black/40 p-2 font-mono text-[10px] leading-snug text-white/70">
      {logs.error ? logs.error.message : lines.length ? lines.join("\n") : "No log output yet."}
    </pre>
  );
}

function JobRow({
  job,
  run,
  password,
  onOpen,
}: {
  job: WrfJob;
  /** The completed-run record (has the nest), when the job is completed. */
  run?: WrfRun | undefined;
  password: string;
  onOpen: (runId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [showLog, setShowLog] = useState(false);
  const active = job.status === "RUNNING" || job.status === "QUEUED";
  const cancel = useMutation({
    mutationFn: () => cancelWrfJob(password, job.id),
    onSuccess: () => {
      toast.success("Run cancelled");
      void queryClient.invalidateQueries({ queryKey: ["wrf"] });
    },
    onError: (e: Error) => toast.error("Could not cancel", { description: e.message }),
  });
  const title = runName(job);
  const area = runAreaKm(job);
  const nest = (run?.nest ?? null) as WrfRun["nest"] | null;
  const projection =
    job.projection === "auto" || !job.projection
      ? job.projection_used
        ? `auto (${job.projection_used})`
        : "auto"
      : job.projection;
  const dxKm = job.grid_dx_m ? job.grid_dx_m / 1000 : null;
  const details: [string, string][] = [
    [
      "Area",
      [
        job.center_lat !== null && job.center_lon !== null
          ? fmtLatLon(job.center_lat, job.center_lon)
          : null,
        area,
      ]
        .filter(Boolean)
        .join(" · ") || "–",
    ],
    ["Start", `${localTime(job.start_time)}`],
    ["End", `${localTime(job.end_time)} (${job.duration_h} h)`],
    ["Seed", job.seed_model.toUpperCase()],
    ["Projection", projection],
    [
      "Resolution",
      dxKm
        ? `${dxKm} km${nest ? ` + ${nest.dx_m ? nest.dx_m / 1000 : Math.round((dxKm / 3) * 10) / 10} km nest` : ""}`
        : "–",
    ],
  ];
  return (
    <li className="rounded-xl border border-white/15 bg-white/[0.06] p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs font-bold text-foreground">{title}</p>
          {job.label === "daily" && (
            <span className="font-mono text-[10px] text-muted-foreground">daily · </span>
          )}
          <span className="font-mono text-[10px] text-muted-foreground">{job.id.slice(0, 8)}</span>
        </div>
        <span
          className={`shrink-0 rounded-lg px-2 py-0.5 font-mono text-[10px] font-bold ${STATUS_STYLE[job.status]}`}
        >
          {job.status}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[10px]">
        {details.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="uppercase tracking-widest text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words text-foreground/90">{v}</dd>
          </div>
        ))}
      </dl>
      {job.status === "RUNNING" && (
        <div className="mt-2">
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${job.progress ?? 0}%` }}
            />
          </div>
          <p className="mt-1 font-mono text-[10px] text-muted-foreground">
            {Math.round(job.progress ?? 0)}%
          </p>
        </div>
      )}
      {job.error_msg && (
        <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-red-500/10 p-2 font-mono text-[10px] text-red-200">
          {job.error_msg.split("\n").slice(0, 4).join("\n")}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {job.status === "COMPLETED" && (
          <button
            type="button"
            onClick={() => onOpen(job.id)}
            className="rounded-lg border border-primary/40 bg-primary/20 px-2.5 py-1 font-mono text-[10px] font-bold text-primary hover:bg-primary/30"
          >
            View in 3D
          </button>
        )}
        {active && (
          <button
            type="button"
            disabled={!password || cancel.isPending}
            onClick={() => cancel.mutate()}
            className="rounded-lg border border-red-400/40 bg-red-500/15 px-2.5 py-1 font-mono text-[10px] font-bold text-red-200 hover:bg-red-500/25 disabled:opacity-40"
            title={password ? "Cancel this run" : "Enter the WRF password first"}
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowLog(!showLog)}
          className="ml-auto flex items-center gap-1 font-mono text-[10px] text-muted-foreground hover:text-foreground"
        >
          Log {showLog ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
      </div>
      {showLog && <JobLogs job={job} />}
    </li>
  );
}

/** Side panel for WRF: plan a run (the box on the map follows these settings) and watch jobs. */
/** The daily run: one place, set by the owner with the WRF password, forecast every day. Anyone
 *  can still pin anywhere; outside this run's area the app shows GFS. */
function DailySection({
  daily,
  loading,
  pinned,
  limits,
  canSubmit,
  pending,
  onUsePin,
}: {
  daily: WrfDaily | undefined;
  loading: boolean;
  pinned: { lat: number; lon: number };
  limits: { max_hours: number; interval_hours: number } | undefined;
  canSubmit: boolean;
  pending: boolean;
  onUsePin: (options: DailyOptions) => void;
}) {
  const loc: WrfDailyLocation | null | undefined = daily?.location;
  const [hours, setHours] = useState(24);
  const [projection, setProjection] = useState<WrfProjection>("auto");
  const [seed, setSeed] = useState<WrfSeed>("gfs");
  const [prefix, setPrefix] = useState("");
  // Start the options from what is stored (once it has loaded).
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (seeded || !daily) return;
    setSeeded(true);
    setHours(loc?.hours ?? daily.hours ?? 24);
    setProjection(loc?.projection ?? "auto");
    setSeed(loc?.seed_model ?? "gfs");
    setPrefix(loc?.name_prefix ?? "");
  }, [seeded, daily, loc]);

  if (loading) {
    return (
      <p className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
      </p>
    );
  }
  const maxH = limits?.max_hours ?? 48;
  const step = limits?.interval_hours ?? 3;
  const lengths = Array.from({ length: Math.floor(maxH / step) }, (_, i) => (i + 1) * step);
  if (!lengths.includes(hours)) lengths.push(hours);
  lengths.sort((x, y) => x - y);
  const stored = loc
    ? [
        `${loc.hours ?? daily?.hours ?? 24} h`,
        `projection ${loc.projection ?? "auto"}`,
        `from ${(loc.seed_model ?? "gfs").toUpperCase()}`,
        loc.name_prefix ? `name "${loc.name_prefix}"` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  return (
    <div className="flex flex-col gap-3 font-mono text-xs">
      <p className="text-muted-foreground">
        A WRF forecast (6 km, with a 2 km nest over the centre) is made every day from the{" "}
        {String(daily?.cycle_hour ?? 0).padStart(2, "0")}Z cycle for one place. Inside its area the
        app shows it automatically; everywhere else it shows GFS.
      </p>
      <div className="rounded-xl bg-white/[0.06] p-3">
        <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Location</div>
        <div className="mt-1 text-sm font-bold">
          {loc ? fmtLatLon(loc.center_lat, loc.center_lon) : "Not set"}
        </div>
        {loc && <div className="text-[10px] text-muted-foreground">since {loc.set_at}</div>}
        {stored && <div className="mt-1 text-[10px] text-muted-foreground">{stored}</div>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Length">
          <select
            className={FIELD}
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {lengths.map((h) => (
              <option key={h} value={h}>
                {h} h
              </option>
            ))}
          </select>
        </Field>
        <SeedSelect value={seed} onChange={setSeed} />
      </div>
      <ProjectionSelect value={projection} onChange={setProjection} />
      <Field label="Name prefix (optional)">
        <input
          className={FIELD}
          value={prefix}
          maxLength={40}
          placeholder="Daily"
          onChange={(e) => setPrefix(e.target.value)}
        />
      </Field>
      <button
        type="button"
        onClick={() =>
          onUsePin({
            hours,
            projection,
            seed_model: seed,
            ...(prefix.trim() ? { name_prefix: prefix.trim() } : {}),
          })
        }
        disabled={!canSubmit}
        className="rounded-xl bg-primary px-3 py-2 font-bold text-primary-foreground disabled:opacity-40"
      >
        {pending ? "Setting…" : `Use the pin (${fmtLatLon(pinned.lat, pinned.lon)})`}
      </button>
      {!canSubmit && !pending && (
        <p className="text-[11px] text-muted-foreground">
          Enter the WRF password below to change it.
        </p>
      )}
      {(daily?.runs ?? []).length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="text-[10px] uppercase tracking-widest text-muted-foreground">
            Recent days
          </div>
          {daily!.runs.map((r) => (
            <div
              key={r.id}
              className="flex justify-between gap-2 rounded-lg bg-white/[0.04] px-2 py-1"
            >
              <span className="min-w-0 truncate">{r.name || r.init_time}</span>
              <span className="shrink-0">
                {r.status}
                {r.status === "RUNNING" ? ` ${Math.round(r.progress ?? 0)}%` : ""}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export type WrfTab = "daily" | "new" | "jobs" | "status";

export function WrfPanel({
  tab,
  onTab,
  draft,
  onDraft,
  pinned,
  view,
  onShowMap,
  onOpenRun,
  onClose,
}: {
  tab: WrfTab;
  onTab: (t: WrfTab) => void;
  draft: WrfDraft | null;
  onDraft: (d: WrfDraft) => void;
  /** Where the user last pinned, offered as the domain centre. */
  pinned: { lat: number; lon: number };
  view: "2d" | "3d";
  onShowMap: () => void;
  onOpenRun: (runId: string) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const setTab = onTab;
  const [password, setPassword] = usePassword();
  const limitsQ = useQuery(wrfLimitsQuery());
  const jobsQ = useQuery(wrfJobsQuery());
  const runsQ = useQuery(wrfRunsQuery());
  const limits = limitsQ.data;

  // Create the draft once the limits are known.
  useEffect(() => {
    if (limits && !draft) onDraft(defaultDraft(pinned.lat, pinned.lon, limits));
  }, [limits, draft, onDraft, pinned.lat, pinned.lon]);

  const hours = draft?.hours ?? 6;
  const estimateQ = useQuery({
    ...wrfEstimateQuery(
      (draft?.dxKm ?? 9) * 1000,
      draft?.points ?? 100,
      draft?.points ?? 100,
      hours,
    ),
    enabled: Boolean(draft),
  });

  const submit = useMutation({
    mutationFn: () => submitWrfRun(password, toSubmit(draft!)),
    onSuccess: (r) => {
      toast.success("WRF run queued", {
        description: `About ${Math.round(r.estimated_minutes)} min once it starts.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["wrf"] });
      setTab("jobs");
    },
    onError: (e: Error) => toast.error("Run not accepted", { description: e.message }),
  });

  const dailyQ = useQuery(wrfDailyQuery());
  const setDaily = useMutation({
    mutationFn: (options: DailyOptions) =>
      setDailyLocation(password, pinned.lat, pinned.lon, options),
    onSuccess: () => {
      toast.success("Daily WRF location set", {
        description: "Today's run is queued; it repeats every day until you set a new place.",
      });
      void queryClient.invalidateQueries({ queryKey: ["wrf"] });
    },
    onError: (e: Error) => toast.error("Location not accepted", { description: e.message }),
  });

  const runById = new Map((runsQ.data ?? []).map((r) => [r.id, r]));
  const set = (patch: Partial<WrfDraft>) => draft && onDraft({ ...draft, ...patch });
  const jobs = jobsQ.data ?? [];
  const activeCount = jobs.filter((j) => j.status === "QUEUED" || j.status === "RUNNING").length;

  return (
    <aside className="pointer-events-auto absolute bottom-3 right-3 top-20 z-30 flex w-[min(92vw,380px)] flex-col overflow-hidden rounded-3xl border border-white/25 bg-slate-900/55 text-foreground shadow-2xl backdrop-blur-3xl sm:top-24">
      <div className="flex items-center justify-between border-b border-white/15 px-4 py-3">
        <h2 className="font-mono text-sm font-bold uppercase tracking-wider">WRF downscaling</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close WRF panel"
          className="rounded-lg p-1 text-muted-foreground hover:bg-white/10 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex gap-1 px-3 pt-3 font-mono text-xs">
        {(["daily", "new", "jobs", "status"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`min-w-0 flex-1 rounded-lg px-1.5 py-1.5 font-bold ${tab === t ? "bg-primary text-primary-foreground" : "bg-white/[0.06] text-muted-foreground hover:text-foreground"}`}
          >
            {t === "daily"
              ? "Daily"
              : t === "new"
                ? "New run"
                : t === "status"
                  ? "Status"
                  : `Runs${activeCount ? ` · ${activeCount}` : ""}`}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 no-scrollbar">
        {tab === "status" ? (
          <StatusView />
        ) : limitsQ.error ? (
          <p className="rounded-lg bg-red-500/10 p-3 font-mono text-xs text-red-200">
            WRF is unavailable: {limitsQ.error.message}
          </p>
        ) : tab === "daily" ? (
          <DailySection
            daily={dailyQ.data}
            loading={dailyQ.isPending}
            pinned={pinned}
            limits={limits}
            canSubmit={Boolean(password) && !setDaily.isPending}
            pending={setDaily.isPending}
            onUsePin={(o) => setDaily.mutate(o)}
          />
        ) : tab === "new" ? (
          !limits || !draft ? (
            <p className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading limits…
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {view === "2d" ? (
                <p className="font-mono text-[11px] text-muted-foreground">
                  Click the map or drag the yellow handle to place the domain.
                </p>
              ) : (
                <button
                  type="button"
                  onClick={onShowMap}
                  className="self-start rounded-lg border border-primary/40 bg-primary/15 px-2.5 py-1 font-mono text-[11px] text-primary"
                >
                  Go to the map to place the domain
                </button>
              )}
              <Field label="Name (optional)">
                <input
                  className={FIELD}
                  value={draft.name}
                  maxLength={80}
                  placeholder="e.g. Delhi monsoon test"
                  onChange={(e) => set({ name: e.target.value })}
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Centre latitude">
                  <input
                    className={FIELD}
                    type="number"
                    step="0.01"
                    value={draft.lat.toFixed(2)}
                    onChange={(e) => set({ lat: Number(e.target.value) })}
                  />
                </Field>
                <Field label="Centre longitude">
                  <input
                    className={FIELD}
                    type="number"
                    step="0.01"
                    value={draft.lon.toFixed(2)}
                    onChange={(e) => set({ lon: Number(e.target.value) })}
                  />
                </Field>
              </div>
              <button
                type="button"
                onClick={() => set({ lat: pinned.lat, lon: pinned.lon })}
                className="self-start rounded-lg border border-white/15 bg-white/[0.07] px-2.5 py-1 font-mono text-[10px] text-muted-foreground hover:text-foreground"
              >
                Use the pinned location
              </button>
              <Field label={`Starts from ${seedName(draft.seed)} cycle (UTC)`}>
                <select
                  className={FIELD}
                  value={draft.cycle}
                  onChange={(e) => set({ cycle: e.target.value })}
                >
                  {recentCycles(limits, new Date(), draft.seed).map((c) => (
                    <option key={c} value={c}>
                      {new Date(c).toUTCString().slice(5, 22)}Z
                    </option>
                  ))}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Length">
                  <select
                    className={FIELD}
                    value={draft.hours}
                    onChange={(e) => set({ hours: Number(e.target.value) })}
                  >
                    {hourChoices(limits).map((h) => (
                      <option key={h} value={h}>
                        {h} h
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Grid spacing">
                  <select
                    className={FIELD}
                    value={draft.dxKm}
                    onChange={(e) => set({ dxKm: Number(e.target.value) })}
                  >
                    {dxChoices(limits).map((d) => (
                      <option key={d} value={d}>
                        {d} km
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label={`Grid points per side: ${draft.points}`}>
                <input
                  type="range"
                  min={limits.points_per_side[0]}
                  max={maxSide(limits)}
                  step={5}
                  value={draft.points}
                  onChange={(e) => set({ points: Number(e.target.value) })}
                  className="w-full accent-primary"
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <SeedSelect
                  value={draft.seed}
                  onChange={(v) =>
                    set({ seed: v, cycle: recentCycles(limits, new Date(), v)[0] ?? draft.cycle })
                  }
                />
                <Field label="Physics">
                  <select
                    className={FIELD}
                    value={draft.physics}
                    onChange={(e) => set({ physics: e.target.value as WrfDraft["physics"] })}
                  >
                    {PHYSICS_CHOICES.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <ProjectionSelect value={draft.projection} onChange={(v) => set({ projection: v })} />
              <p className="rounded-xl border border-white/15 bg-white/[0.06] p-3 font-mono text-[11px] leading-relaxed">
                {draft.points} × {draft.points} points at {draft.dxKm} km = {extentKm(draft)} km ×{" "}
                {extentKm(draft)} km, {draft.hours} h.
                <br />
                Estimated run time:{" "}
                <strong>
                  {estimateQ.data ? `about ${Math.round(estimateQ.data.minutes)} min` : "…"}
                </strong>
                {limits.max_active ? ` · up to ${limits.max_active} runs queue at once` : ""}
              </p>
              <button
                type="button"
                disabled={!password || submit.isPending}
                onClick={() => submit.mutate()}
                className="rounded-xl bg-primary px-3 py-2 font-mono text-xs font-bold text-primary-foreground disabled:opacity-40"
              >
                {submit.isPending ? "Submitting…" : "Run WRF"}
              </button>
              {!password && (
                <p className="font-mono text-[10px] text-muted-foreground">
                  Enter the WRF password below to submit.
                </p>
              )}
            </div>
          )
        ) : jobsQ.error ? (
          <p className="rounded-lg bg-red-500/10 p-3 font-mono text-xs text-red-200">
            {jobsQ.error.message}
          </p>
        ) : jobs.length === 0 ? (
          <p className="font-mono text-xs text-muted-foreground">No runs yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {jobs.map((j) => (
              <JobRow
                key={j.id}
                job={j}
                run={runById.get(j.id)}
                password={password}
                onOpen={onOpenRun}
              />
            ))}
          </ul>
        )}
      </div>

      <div className="border-t border-white/15 px-4 py-3">
        <Field label="WRF password (kept for this tab only)">
          <input
            className={FIELD}
            type="password"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
      </div>
    </aside>
  );
}
