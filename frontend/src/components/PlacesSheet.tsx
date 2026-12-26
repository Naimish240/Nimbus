import { useEffect } from "react";
import { X } from "lucide-react";
import { SkyAlertsCard } from "@/components/SkyAlertsCard";

/** Saved places and sky alerts, straight from the bell on the main screen. */
export function PlacesSheet({
  onClose,
  onEditPlace,
  problem,
}: {
  onClose: () => void;
  onEditPlace: (index?: number) => void;
  problem: string | null;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Places and sky alerts"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-3xl border border-white/20 bg-slate-900 text-foreground shadow-2xl sm:rounded-3xl"
      >
        <div className="flex shrink-0 items-center justify-between py-3 pl-5 pr-3">
          <h2 className="text-base font-bold">Places and sky alerts</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-white/10 hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain px-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SkyAlertsCard onEditPlace={onEditPlace} firstProblem={problem} />
        </div>
      </div>
    </div>
  );
}
