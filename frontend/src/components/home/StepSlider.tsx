import { formatSpan, stepLabel } from "@/lib/time";

type Variant = "panel" | "sheet";

const BTN: Record<Variant, string> = {
  panel:
    "text-[10px] px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-muted-foreground hover:text-foreground border border-white/15 disabled:opacity-30 disabled:pointer-events-none transition-colors shrink-0 font-bold",
  sheet:
    "text-[10px] px-2.5 py-1 rounded-lg bg-foreground/10 hover:bg-foreground/20 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:pointer-events-none transition-colors shrink-0 font-bold",
};
const RANGE: Record<Variant, string> = {
  panel: "w-full accent-primary cursor-pointer h-2 rounded-lg bg-white/10",
  sheet: "w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10",
};

/** Previous / slider / next over the timeline's steps, with tick labels in hours from now. */
export function StepSlider({
  variant,
  index,
  count,
  offsets,
  onChange,
}: {
  variant: Variant;
  index: number;
  count: number;
  /** Minutes from the first step to each step. */
  offsets: number[];
  onChange: (index: number) => void;
}) {
  const last = Math.max(0, count - 1);
  // Steps may be uneven (30 min inside a WRF run, 1 h after it). At an end, the other side's step.
  const gap = (i: number) => (offsets[i + 1] ?? 0) - (offsets[i] ?? 0);
  const back = formatSpan(last === 0 ? 60 : gap(Math.max(0, index - 1)));
  const ahead = formatSpan(last === 0 ? 60 : gap(Math.min(last - 1, index)));
  // Five evenly spaced tick labels (fewer when the timeline is short).
  const ticks = Array.from(new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * last))));
  return (
    <div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={index <= 0}
          onClick={() => onChange(Math.max(0, index - 1))}
          className={BTN[variant]}
          title={`Previous forecast step (-${back})`}
        >
          -{back}
        </button>
        <input
          type="range"
          min="0"
          max={last}
          step="1"
          value={index}
          disabled={last === 0}
          onChange={(e) => onChange(Number(e.target.value))}
          className={RANGE[variant]}
        />
        <button
          type="button"
          disabled={index >= last}
          onClick={() => onChange(Math.min(last, index + 1))}
          className={BTN[variant]}
          title={`Next forecast step (+${ahead})`}
        >
          +{ahead}
        </button>
      </div>
      <div
        className={`flex justify-between font-mono text-[9px] tracking-widest text-muted-foreground px-1 ${
          variant === "panel" ? "uppercase" : "mt-1 uppercase"
        }`}
      >
        {ticks.map((i) => (
          <span
            key={i}
            className={variant === "panel" && i === index ? "text-primary font-bold" : ""}
          >
            {stepLabel(i, offsets)}
          </span>
        ))}
      </div>
    </div>
  );
}
