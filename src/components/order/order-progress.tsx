import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";

const DINE_IN = [
  { key: "received", label: "Received" },
  { key: "confirmed", label: "Confirmed" },
  { key: "preparing", label: "Preparing" },
  { key: "ready", label: "Ready" },
  { key: "served", label: "Served" },
] as const;
const DELIVERY = [
  { key: "received", label: "Received" },
  { key: "confirmed", label: "Confirmed" },
  { key: "preparing", label: "Preparing" },
  { key: "out_for_delivery", label: "On its way" },
  { key: "delivered", label: "Delivered" },
] as const;

/** Index of the step an order has reached (0-based). "pending" counts as just received. */
function reached(type: "dine_in" | "delivery", status: string): number {
  const steps = type === "delivery" ? DELIVERY : DINE_IN;
  const s = status === "pending" ? "received" : status === "completed" ? (type === "delivery" ? "delivered" : "served") : status;
  // "ready" for delivery sits between preparing and on-its-way.
  if (type === "delivery" && s === "ready") return 2;
  const i = steps.findIndex((x) => x.key === s);
  return i < 0 ? 0 : i;
}

/** Step-by-step progress. The current step is named in text, so colour is never the only cue. */
export function OrderProgress({ type, status }: { type: "dine_in" | "delivery"; status: string }) {
  if (status === "cancelled") {
    return (
      <p role="status" className="flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm font-medium text-danger">
        <X aria-hidden className="h-4 w-4" /> This order was cancelled.
      </p>
    );
  }
  const steps = type === "delivery" ? DELIVERY : DINE_IN;
  const at = reached(type, status);
  const done = at === steps.length - 1;
  return (
    <ol aria-label="Order progress" className="mt-4 flex items-start" data-progress={steps[at].key}>
      {steps.map((st, i) => {
        const complete = i < at || (done && i === at);
        const current = i === at && !done;
        return (
          <li key={st.key} aria-current={current ? "step" : undefined} className="relative flex flex-1 flex-col items-center gap-1.5 text-center">
            {i > 0 && <span aria-hidden className={cn("absolute right-1/2 top-4 h-0.5 w-full -translate-y-1/2", i <= at ? "bg-success" : "bg-border")} />}
            <span
              className={cn(
                "relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-bold",
                complete ? "border-success bg-success text-white" : current ? "border-accent bg-surface text-accent ring-4 ring-accent/20" : "border-border bg-surface text-muted-foreground",
              )}
            >
              {complete ? <Check aria-hidden className="h-4 w-4" /> : i + 1}
            </span>
            <span className={cn("text-[11px] leading-tight sm:text-xs", current ? "font-semibold text-foreground" : "text-muted-foreground")}>
              {st.label}
              {current && <span className="sr-only"> (current step)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
