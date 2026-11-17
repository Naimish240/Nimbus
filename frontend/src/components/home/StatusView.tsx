import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { serverStatusQuery } from "@/lib/api";
import type { WrfQueueItem } from "@/lib/api-types";
import { localTime, relativeTime, runName } from "@/lib/wrf";

const LABEL = "font-mono text-[10px] uppercase tracking-widest text-muted-foreground";

/** "2026-11-17T12:00Z" as a cycle label in the viewer's timezone, with UTC for reference. */
const cycleText = (iso: string | null) => {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return `${d.toUTCString().slice(5, 22)}Z`;
};

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-white/15 bg-white/[0.06] p-3">
      <h3 className={LABEL}>{title}</h3>
      <div className="mt-1.5 flex flex-col gap-1">{children}</div>
    </section>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{k}</span>
      <span className="min-w-0 break-words text-right text-foreground">{v}</span>
    </div>
  );
}

function Pill({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span
      className={`rounded-lg px-1.5 py-0.5 text-[10px] font-bold ${ok ? "bg-emerald-500/25 text-emerald-200" : "bg-yellow-500/20 text-yellow-200"}`}
    >
      {children}
    </span>
  );
}

function Bar({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full bg-primary transition-all"
          style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        />
      </div>
      <p className="mt-1 text-[10px] text-muted-foreground">{label}</p>
    </div>
  );
}

function QueueItem({ r, now }: { r: WrfQueueItem; now: number }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-white/[0.04] px-2 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-bold">{runName(r)}</span>
        <span className="shrink-0 text-[10px] text-muted-foreground">
          {r.status === "RUNNING"
            ? `${Math.round(r.progress ?? 0)}%`
            : r.created
              ? relativeTime(r.created, now)
              : r.status}
        </span>
      </div>
      {r.status === "RUNNING" && (
        <Bar value={r.progress ?? 0} label={`started ${relativeTime(r.started, now)}`} />
      )}
    </div>
  );
}

/** What the server is doing: GFS download, IFS, terrain data and the WRF queue. Public data,
 *  refreshed every 30 s. */
export function StatusView() {
  const q = useQuery(serverStatusQuery());
  // Re-render every 30 s so the relative times keep up between fetches.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (q.dataUpdatedAt) setNow(Date.now());
  }, [q.dataUpdatedAt]);

  if (q.isPending) {
    return (
      <p className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading status…
      </p>
    );
  }
  if (q.error) {
    return (
      <p className="rounded-lg bg-red-500/10 p-3 font-mono text-xs text-red-200">
        Status unavailable: {q.error.message}
      </p>
    );
  }
  const s = q.data;
  const g = s.gfs;
  const pct = g.hours_total ? (100 * g.hours_on_disk) / g.hours_total : 0;
  const last = s.wrf.last_finished;
  return (
    <div className="flex flex-col gap-3 font-mono text-xs">
      <Card title="GFS download">
        <Row k="Fetching cycle" v={cycleText(g.target_cycle)} />
        <Bar value={pct} label={`${g.hours_on_disk} of ${g.hours_total} hours on disk`} />
        <Row k="Complete" v={<Pill ok={g.complete}>{g.complete ? "yes" : "downloading"}</Pill>} />
        <Row k="Serving cycle" v={cycleText(g.serving_cycle)} />
        <Row k="Last check" v={relativeTime(g.last_check, now)} />
        <Row k="Next check" v={relativeTime(g.next_check, now)} />
      </Card>

      <Card title="IFS">
        <Row k="Latest cycle" v={cycleText(s.ifs.latest_cycle)} />
        <Row
          k="Files"
          v={
            <>
              {s.ifs.files}{" "}
              <Pill ok={s.ifs.complete}>{s.ifs.complete ? "complete" : "partial"}</Pill>
            </>
          }
        />
      </Card>

      <Card title="Terrain data (WRF)">
        <Row
          k="Ready"
          v={<Pill ok={s.geog.ready}>{s.geog.ready ? "ready" : "missing parts"}</Pill>}
        />
        {s.geog.missing.length > 0 && (
          <p className="break-words text-[10px] text-yellow-200">
            Missing: {s.geog.missing.join(", ")}
          </p>
        )}
      </Card>

      <Card title="WRF runs">
        {s.wrf.active.length === 0 && s.wrf.queued.length === 0 && (
          <p className="text-muted-foreground">Idle: nothing running or queued.</p>
        )}
        {s.wrf.active.map((r) => (
          <QueueItem key={r.id} r={r} now={now} />
        ))}
        {s.wrf.queued.length > 0 && (
          <>
            <p className={`${LABEL} mt-1`}>Queued ({s.wrf.queued.length})</p>
            {s.wrf.queued.map((r) => (
              <QueueItem key={r.id} r={r} now={now} />
            ))}
          </>
        )}
        {last && (
          <div className="mt-1 border-t border-white/10 pt-1.5">
            <Row k="Last finished" v={runName(last)} />
            <Row
              k={last.status}
              v={`${relativeTime(last.finished, now)} · ${localTime(last.finished)}`}
            />
          </div>
        )}
      </Card>

      <p className="text-[10px] text-muted-foreground">
        Server time {localTime(s.server_time)} · refreshes every 30 s
      </p>
    </div>
  );
}
