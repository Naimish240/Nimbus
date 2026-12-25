import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import {
  cancelWrfJob,
  setDailyLocation,
  stopDailyRun,
  submitWrfRun,
  wrfDailyQuery,
  wrfJobsQuery,
  wrfLimitsQuery,
  wrfLogsQuery,
  wrfPlanQuery,
  wrfRunsQuery,
} from "@/lib/api";
import type {
  WrfDaily,
  WrfJob,
  WrfLimits,
  WrfPlan,
  WrfProjection,
  WrfRun,
  WrfSeed,
  WrfStatus,
} from "@/lib/api-types";
import {
  applyPreset,
  chainText,
  defaultDraft,
  draftFromDaily,
  draftFromRun,
  durationText,
  fmtDx,
  fmtLatLon,
  fmtSize,
  hourChoices,
  LATEST,
  localTime,
  nextDailyRun,
  PHYSICS_CHOICES,
  PRESETS,
  presetOf,
  PROJECTION_CHOICES,
  projectionHint,
  readyText,
  recentCycles,
  relativeTime,
  runChainText,
  runName,
  seedName,
  SEED_CHOICES,
  sizeRangeKm,
  targetDxChoices,
  toDailyOptions,
  toSubmit,
  withTargetDx,
  type WrfDraft,
} from "@/lib/wrf";
import { StatusView } from "@/components/home/StatusView";
import { assignRunColors } from "@/lib/run-colors";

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
  color,
  password,
  highlight,
  onOpen,
  onAgain,
  onMakeDaily,
}: {
  job: WrfJob;
  /** The completed-run record (has the levels), when the job is completed. */
  run?: WrfRun | undefined;
  /** The run's colour on the map (lib/run-colors.ts), for runs that are on it. */
  color?: string | undefined;
  password: string;
  highlight: boolean;
  onOpen: (runId: string) => void;
  onAgain: (job: WrfJob, run: WrfRun | undefined) => void;
  onMakeDaily: (job: WrfJob, run: WrfRun | undefined) => void;
}) {
  const queryClient = useQueryClient();
  const [showLog, setShowLog] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [highlight]);
  const active = job.status === "RUNNING" || job.status === "QUEUED";
  const cancel = useMutation({
    mutationFn: () => cancelWrfJob(password, job.id),
    onSuccess: () => {
      toast.success("Run cancelled");
      void queryClient.invalidateQueries({ queryKey: ["wrf"] });
    },
    onError: (e: Error) => toast.error("Could not cancel", { description: e.message }),
  });
  const chain = runChainText({ ...job, ...(run?.levels ? { levels: run.levels } : {}) });
  const projection =
    job.projection === "auto" || !job.projection
      ? job.projection_used
        ? `auto (${job.projection_used})`
        : "auto"
      : job.projection;
  const details: [string, string][] = [
    [
      "Place",
      job.center_lat !== null && job.center_lon !== null
        ? fmtLatLon(job.center_lat, job.center_lon)
        : "–",
    ],
    ["Levels", chain ?? "–"],
    ["Start", `${localTime(job.start_time)}`],
    ["End", `${localTime(job.end_time)} (${job.duration_h} h)`],
    ["Seed", job.seed_model.toUpperCase()],
    ["Projection", projection],
  ];
  const BTN =
    "rounded-lg border border-white/20 bg-white/[0.07] px-2.5 py-1 font-mono text-[10px] font-bold text-foreground hover:bg-white/15";
  return (
    <li
      ref={ref}
      className={`rounded-xl border p-3 ${highlight ? "border-primary/70 bg-primary/10 ring-2 ring-primary/40" : "border-white/15 bg-white/[0.06]"}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex min-w-0 items-center gap-1.5 font-mono text-xs font-bold text-foreground">
            {color && (
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-sm"
                style={{ background: color }}
                title="This run's colour on the map"
              />
            )}
            <span className="truncate">{runName(job)}</span>
          </p>
          {job.label === "daily" && (
            <span className="font-mono text-[10px] text-muted-foreground">daily · </span>
          )}
          {highlight && (
            <span className="font-mono text-[10px] font-bold text-primary">new · </span>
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
        <button type="button" onClick={() => onAgain(job, run)} className={BTN}>
          Run again
        </button>
        <button type="button" onClick={() => onMakeDaily(job, run)} className={BTN}>
          Make this daily
        </button>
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

/** The levels of a plan as a chain of small pills: "18 km · 1080 km → 6 km · 360 km → 2 km · 120 km
 *  (yours)", with a note for levels that simulate storms directly. */
function LevelChain({ plan, loading }: { plan: WrfPlan | undefined; loading: boolean }) {
  if (!plan) {
    return (
      <p className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" /> Working out the levels…
      </p>
    );
  }
  const last = plan.domains.length - 1;
  const direct = plan.domains.filter((d) => !d.cumulus);
  return (
    <div className={`flex flex-col gap-1 ${loading ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
        {plan.domains.map((d, i) => (
          <span key={d.level} className="flex items-center gap-1">
            {i > 0 && <span className="text-muted-foreground">→</span>}
            <span
              className={`rounded-md border px-1.5 py-0.5 ${i === last ? "border-primary/60 bg-primary/20 font-bold text-primary" : "border-white/15 bg-white/[0.06]"}`}
            >
              {fmtDx(d.dx_m)} · {fmtSize(d.size_km)}
              {i === last && plan.domains.length > 1 ? " (yours)" : ""}
            </span>
          </span>
        ))}
      </div>
      {direct.length > 0 && (
        <p className="font-mono text-[10px] text-muted-foreground">
          {direct.map((d) => fmtDx(d.dx_m)).join(", ")}: storms simulated directly
        </p>
      )}
    </div>
  );
}

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.04] p-3">
      <h3 className="flex items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-wider">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">
          {n}
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-bold ${active ? "border-primary bg-primary text-primary-foreground" : "border-white/15 bg-white/[0.07] text-muted-foreground hover:text-foreground"}`}
    >
      {children}
    </button>
  );
}

/** Current time in ms, refreshed every 30 s (for "ready about 13:40"). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

const LENGTH_CHIPS = [6, 12, 24];

/** The guided flow: Where / How detailed / When / More options / Summary + Start. Used for a
 *  one-off run and (mode "daily") for changing the daily run. */
function RunFlow({
  draft,
  set,
  limits,
  plan,
  planLoading,
  planError,
  pinned,
  view,
  onShowMap,
  activeCount,
  canStart,
  pending,
  onStart,
  onCancel,
}: {
  draft: WrfDraft;
  set: (patch: Partial<WrfDraft>) => void;
  limits: WrfLimits;
  plan: WrfPlan | undefined;
  planLoading: boolean;
  planError: Error | null;
  pinned: { lat: number; lon: number };
  view: "2d" | "3d";
  onShowMap: () => void;
  activeCount: number;
  canStart: boolean;
  pending: boolean;
  onStart: () => void;
  onCancel: () => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const daily = draft.mode === "daily";
  const preset = presetOf(draft);
  const [customOpen, setCustomOpen] = useState(preset === "custom");
  const showCustom = customOpen || preset === "custom";
  const [lo, hi] = sizeRangeKm(limits);
  const lengths = hourChoices(limits);
  const chips = LENGTH_CHIPS.filter((h) => h <= limits.max_hours);
  const cycles = recentCycles(limits, new Date(), draft.seed);
  const errors = [...(plan?.errors ?? []), ...(planError ? [planError.message] : [])];
  const projectionUsed = plan?.projection_used;
  const now = useNow();
  const ready = plan ? readyText(plan.estimated_minutes, now, activeCount) : "…";
  const rows: [string, string][] = [
    ["Place", fmtLatLon(draft.lat, draft.lon)],
    ["Levels", plan ? chainText(plan.domains) : "…"],
    ["Seed", seedName(draft.seed)],
    [
      "Projection",
      draft.projection === "auto"
        ? `auto${projectionUsed ? ` (${projectionUsed})` : ""}`
        : draft.projection,
    ],
    ["Length", `${draft.hours} h`],
    [
      "Starts from",
      daily
        ? "the daily cycle, every day"
        : draft.cycle === LATEST
          ? `the latest ${seedName(draft.seed)} forecast`
          : `${seedName(draft.seed)} cycle ${new Date(draft.cycle).toUTCString().slice(5, 22)}Z`,
    ],
    ...(plan && !daily
      ? ([
          ["Run time", durationText(plan.estimated_minutes)],
          ["Done", ready],
        ] as [string, string][])
      : plan
        ? ([["Run time", `${durationText(plan.estimated_minutes)} each day`]] as [string, string][])
        : []),
  ];
  return (
    <div className="flex flex-col gap-3">
      {daily && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary/10 p-2 font-mono text-[11px]">
          <span>Changing the daily run. Nothing runs until you save.</span>
          <button type="button" onClick={onCancel} className="shrink-0 font-bold text-primary">
            Cancel
          </button>
        </div>
      )}

      <Section n={1} title="Where">
        <p className="font-mono text-sm font-bold">{fmtLatLon(draft.lat, draft.lon)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => set({ lat: pinned.lat, lon: pinned.lon })}
            className="rounded-lg border border-primary/40 bg-primary/15 px-2.5 py-1.5 font-mono text-[11px] font-bold text-primary"
          >
            Use the pin ({fmtLatLon(pinned.lat, pinned.lon)})
          </button>
        </div>
        {view === "2d" ? (
          <p className="font-mono text-[10px] text-muted-foreground">
            or tap the map / drag the yellow handle. The boxes show every level.
          </p>
        ) : (
          <button
            type="button"
            onClick={onShowMap}
            className="self-start rounded-lg border border-white/15 bg-white/[0.07] px-2.5 py-1 font-mono text-[10px] text-muted-foreground hover:text-foreground"
          >
            or go to the map to tap a place or drag the box
          </button>
        )}
      </Section>

      <Section n={2} title="How detailed">
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <Chip
              key={p.id}
              active={preset === p.id}
              onClick={() => {
                setCustomOpen(false);
                onPreset(p.id);
              }}
            >
              {p.label} · {fmtDx(p.dxM)}
            </Chip>
          ))}
          <Chip
            active={showCustom && preset === "custom"}
            onClick={() => setCustomOpen(!showCustom)}
          >
            Custom
          </Chip>
        </div>
        {showCustom && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Grid spacing">
              <select
                className={FIELD}
                value={draft.targetDxM}
                onChange={(e) => onTarget(Number(e.target.value))}
              >
                {targetDxChoices(limits).map((d) => (
                  <option key={d} value={d}>
                    {fmtDx(d)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Area (km across)">
              <input
                className={FIELD}
                type="number"
                min={lo}
                max={hi}
                step={10}
                value={draft.sizeKm}
                onChange={(e) =>
                  set({ sizeKm: Math.min(hi, Math.max(lo, Number(e.target.value) || lo)) })
                }
              />
            </Field>
            <input
              type="range"
              aria-label="Area in km"
              className="col-span-2 w-full accent-primary"
              min={lo}
              max={hi}
              step={10}
              value={draft.sizeKm}
              onChange={(e) => set({ sizeKm: Number(e.target.value) })}
            />
          </div>
        )}
        <LevelChain plan={plan} loading={planLoading} />
      </Section>

      {!daily && (
        <Section n={3} title="When">
          <Field label={`Starts from (${seedName(draft.seed)}, UTC)`}>
            <select
              className={FIELD}
              value={draft.cycle}
              onChange={(e) => set({ cycle: e.target.value })}
            >
              <option value={LATEST}>
                Latest forecast
                {cycles[0] ? ` (${new Date(cycles[0]).toUTCString().slice(5, 22)}Z)` : ""}
              </option>
              {cycles.map((c) => (
                <option key={c} value={c}>
                  {new Date(c).toUTCString().slice(5, 22)}Z
                </option>
              ))}
            </select>
          </Field>
          <LengthPicker draft={draft} set={set} chips={chips} lengths={lengths} />
        </Section>
      )}
      {daily && (
        <Section n={3} title="How long">
          <LengthPicker draft={draft} set={set} chips={chips} lengths={lengths} />
        </Section>
      )}

      <section className="rounded-xl border border-white/10 bg-white/[0.04]">
        <button
          type="button"
          onClick={() => setMoreOpen(!moreOpen)}
          aria-expanded={moreOpen}
          className="flex w-full items-center justify-between gap-2 p-3 font-mono text-[11px] font-bold uppercase tracking-wider"
        >
          <span className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/15 text-[10px]">
              4
            </span>
            More options
          </span>
          {moreOpen ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
        {moreOpen && (
          <div className="flex flex-col gap-3 px-3 pb-3">
            <div className="grid grid-cols-2 gap-2">
              <SeedSelect
                value={draft.seed}
                onChange={(v) =>
                  set({ seed: v, ...(draft.cycle === LATEST ? {} : { cycle: LATEST }) })
                }
              />
              {!daily && (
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
              )}
            </div>
            <ProjectionSelect value={draft.projection} onChange={(v) => set({ projection: v })} />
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
            <Field label={daily ? "Name prefix (optional)" : "Name (optional)"}>
              <input
                className={FIELD}
                value={draft.name}
                maxLength={daily ? 40 : 80}
                placeholder={daily ? "Daily" : "e.g. Delhi monsoon test"}
                onChange={(e) => set({ name: e.target.value })}
              />
            </Field>
          </div>
        )}
      </section>

      <Section n={5} title="Summary">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-[11px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="uppercase tracking-widest text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words font-bold">{v}</dd>
            </div>
          ))}
        </dl>
        {errors.length > 0 && (
          <ul className="flex flex-col gap-1 rounded-lg bg-red-500/10 p-2 font-mono text-[11px] text-red-200">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
        <button
          type="button"
          disabled={!canStart || !plan || errors.length > 0 || pending}
          onClick={onStart}
          className="rounded-xl bg-primary px-3 py-2.5 font-mono text-xs font-bold text-primary-foreground disabled:opacity-40"
        >
          {pending ? "Submitting…" : daily ? "Save as daily" : "Start run"}
        </button>
        {!canStart && (
          <p className="font-mono text-[10px] text-muted-foreground">
            Enter the WRF password below to {daily ? "save" : "start"}.
          </p>
        )}
      </Section>
    </div>
  );

  function onPreset(id: string) {
    const d = applyPreset(draft, id);
    set({ targetDxM: d.targetDxM, sizeKm: d.sizeKm });
  }
  function onTarget(dxM: number) {
    const d = withTargetDx(draft, dxM, limits);
    set({ targetDxM: d.targetDxM, sizeKm: d.sizeKm });
  }
}

function LengthPicker({
  draft,
  set,
  chips,
  lengths,
}: {
  draft: WrfDraft;
  set: (patch: Partial<WrfDraft>) => void;
  chips: number[];
  lengths: number[];
}) {
  const other = !chips.includes(draft.hours);
  return (
    <div className="flex flex-col gap-1">
      <span className={LABEL}>Length</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.map((h) => (
          <Chip key={h} active={draft.hours === h} onClick={() => set({ hours: h })}>
            {h} h
          </Chip>
        ))}
        <select
          aria-label="Other length"
          className={`${FIELD} !w-auto ${other ? "border-primary/60" : ""}`}
          value={other ? draft.hours : ""}
          onChange={(e) => e.target.value && set({ hours: Number(e.target.value) })}
        >
          <option value="">other…</option>
          {lengths.map((h) => (
            <option key={h} value={h}>
              {h} h
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** The daily run at a glance, with a button that opens the flow to change it. */
function DailySummary({
  daily,
  loading,
  limits,
  password,
  stopping,
  onChange,
  onStop,
}: {
  daily: WrfDaily | undefined;
  loading: boolean;
  limits: WrfLimits | undefined;
  password: string;
  stopping: boolean;
  onChange: () => void;
  onStop: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const loc = daily?.location;
  const dx = loc?.target_dx_m ?? limits?.default_target?.dx_m ?? 2000;
  const size = loc?.target_size_km ?? limits?.default_target?.size_km ?? 120;
  const hours = loc?.hours ?? daily?.hours ?? 30;
  const seed: WrfSeed = loc?.seed_model ?? "gfs";
  const planQ = useQuery({
    ...wrfPlanQuery({
      targetDxM: dx,
      sizeKm: size,
      hours,
      lat: loc?.center_lat ?? 0,
      lon: loc?.center_lon ?? 0,
      projection: loc?.projection ?? "auto",
      seed,
    }),
    enabled: Boolean(loc),
  });
  if (loading) {
    return (
      <p className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
      </p>
    );
  }
  const next = nextDailyRun(daily?.cycle_hour ?? 0, seed);
  const rows: [string, string][] = loc
    ? [
        ["Place", fmtLatLon(loc.center_lat, loc.center_lon)],
        ["Levels", planQ.data ? chainText(planQ.data.domains) : `${fmtDx(dx)} · ${fmtSize(size)}`],
        ["Length", `${hours} h`],
        ["Seed", seedName(seed)],
        [
          "Projection",
          loc.projection && loc.projection !== "auto"
            ? loc.projection
            : `auto${planQ.data ? ` (${planQ.data.projection_used})` : ""}`,
        ],
        ["Next run", `${localTime(next)} (${relativeTime(next)})`],
      ]
    : [];
  return (
    <div className="rounded-xl border border-white/15 bg-white/[0.06] p-3 font-mono text-xs">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Daily run</div>
      {loc ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="uppercase tracking-widest text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words font-bold">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-1 text-sm font-bold">Not set</p>
      )}
      <button
        type="button"
        onClick={onChange}
        disabled={!limits}
        className="mt-3 rounded-lg border border-primary/40 bg-primary/20 px-3 py-1.5 font-bold text-primary hover:bg-primary/30 disabled:opacity-40"
      >
        {loc ? "Change" : "Set up"}
      </button>
      {loc && !asking && (
        <button
          type="button"
          disabled={!password || stopping}
          onClick={() => setAsking(true)}
          title={password ? "Stop repeating this run" : "Enter the WRF password first"}
          className="ml-2 mt-3 rounded-lg border border-white/20 px-3 py-1.5 font-bold text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          {stopping ? "Turning off…" : "Turn off"}
        </button>
      )}
      {loc && asking && (
        <div className="mt-3 space-y-2 rounded-lg border border-white/15 p-2 text-[11px]">
          <p>
            Stop the daily run? A queued run is cancelled. Sky alerts and detailed forecasts here
            end when the last run expires.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setAsking(false);
                onStop();
              }}
              className="rounded-lg border border-red-400/40 bg-red-500/20 px-3 py-1.5 font-bold text-red-200"
            >
              Turn off
            </button>
            <button
              type="button"
              onClick={() => setAsking(false)}
              className="rounded-lg border border-white/20 px-3 py-1.5 font-bold"
            >
              Keep it
            </button>
          </div>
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
  plan,
  planLoading,
  planError,
  pinned,
  view,
  onShowMap,
  onOpenRun,
  onClose,
}: {
  tab: WrfTab;
  onTab: (t: WrfTab) => void;
  draft: WrfDraft | null;
  onDraft: (d: WrfDraft | null) => void;
  /** What /wrf/plan says the draft would run (fetched by the page, which also draws it). */
  plan: WrfPlan | undefined;
  planLoading: boolean;
  planError: Error | null;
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
  const [highlight, setHighlight] = useState<string | null>(null);
  const limitsQ = useQuery(wrfLimitsQuery());
  const jobsQ = useQuery(wrfJobsQuery());
  const runsQ = useQuery(wrfRunsQuery());
  // Same colours as the map (both use the whole /wrf/runs list).
  const runColors = useMemo(() => assignRunColors(runsQ.data ?? []), [runsQ.data]);
  const limits = limitsQ.data;

  // Create the draft once the limits are known.
  useEffect(() => {
    if (limits && !draft) onDraft(defaultDraft(pinned.lat, pinned.lon, limits));
  }, [limits, draft, onDraft, pinned.lat, pinned.lon]);
  useEffect(() => {
    if (!highlight) return;
    const id = setTimeout(() => setHighlight(null), 12_000);
    return () => clearTimeout(id);
  }, [highlight]);

  const submit = useMutation({
    mutationFn: () => submitWrfRun(password, toSubmit(draft!, limits!)),
    onSuccess: (r) => {
      toast.success("WRF run queued", {
        description: `About ${Math.round(r.estimated_minutes)} min once it starts.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["wrf"] });
      setHighlight(r.job_id);
      setTab("jobs");
    },
    onError: (e: Error) => toast.error("Run not accepted", { description: e.message }),
  });

  const dailyQ = useQuery(wrfDailyQuery());
  const stopDaily = useMutation({
    mutationFn: () => stopDailyRun(password),
    onSuccess: () => {
      toast.success("Daily WRF run turned off");
      void queryClient.invalidateQueries({ queryKey: ["wrf"] });
    },
    onError: (e: Error) => toast.error("Could not turn it off", { description: e.message }),
  });
  const setDaily = useMutation({
    mutationFn: () => setDailyLocation(password, draft!.lat, draft!.lon, toDailyOptions(draft!)),
    onSuccess: () => {
      toast.success("Daily WRF run saved", {
        description: "Today's run is queued; it repeats every day until you change it.",
      });
      void queryClient.invalidateQueries({ queryKey: ["wrf"] });
      resetDraft();
      setTab("daily");
    },
    onError: (e: Error) => toast.error("Daily run not accepted", { description: e.message }),
  });

  const resetDraft = () => {
    if (limits) onDraft(defaultDraft(pinned.lat, pinned.lon, limits));
  };
  const runById = new Map((runsQ.data ?? []).map((r) => [r.id, r]));
  const set = (patch: Partial<WrfDraft>) => draft && onDraft({ ...draft, ...patch });
  const jobs = jobsQ.data ?? [];
  const activeCount = jobs.filter((j) => j.status === "QUEUED" || j.status === "RUNNING").length;

  const openFlow = (d: WrfDraft) => {
    onDraft(d);
    setTab("new");
  };
  const again = (job: WrfJob, run: WrfRun | undefined, mode: "run" | "daily") => {
    if (!limits) return;
    openFlow(
      draftFromRun(
        { ...job, ...(run?.levels ? { levels: run.levels } : {}) },
        limits,
        mode,
        pinned,
      ),
    );
  };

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
          <div className="flex flex-col gap-3 font-mono text-xs">
            <p className="text-muted-foreground">
              One place is forecast with WRF every day. Inside its area the app shows it
              automatically; everywhere else it shows GFS.
            </p>
            <DailySummary
              daily={dailyQ.data}
              loading={dailyQ.isPending}
              password={password}
              stopping={stopDaily.isPending}
              onStop={() => stopDaily.mutate()}
              limits={limits}
              onChange={() =>
                limits &&
                openFlow(draftFromDaily(dailyQ.data?.location, dailyQ.data?.hours, limits, pinned))
              }
            />
            {(dailyQ.data?.runs ?? []).length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-[10px] uppercase tracking-widest text-muted-foreground">
                  Recent days
                </div>
                {dailyQ.data!.runs.map((r) => (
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
        ) : tab === "new" ? (
          !limits || !draft ? (
            <p className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading limits…
            </p>
          ) : (
            <RunFlow
              draft={draft}
              set={set}
              limits={limits}
              plan={plan}
              planLoading={planLoading}
              planError={planError}
              pinned={pinned}
              view={view}
              onShowMap={onShowMap}
              activeCount={activeCount}
              canStart={Boolean(password)}
              pending={submit.isPending || setDaily.isPending}
              onStart={() => (draft.mode === "daily" ? setDaily.mutate() : submit.mutate())}
              onCancel={() => {
                resetDraft();
                setTab("daily");
              }}
            />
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
                color={runById.has(j.id) ? runColors.get(j.id) : undefined}
                password={password}
                highlight={j.id === highlight}
                onOpen={onOpenRun}
                onAgain={(job, run) => again(job, run, "run")}
                onMakeDaily={(job, run) => again(job, run, "daily")}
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
