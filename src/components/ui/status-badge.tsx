import { cn } from "@/lib/utils";

export const ORDER_STATUSES = [
  "pending",
  "received",
  "confirmed",
  "preparing",
  "ready",
  "served",
  "out_for_delivery",
  "delivered",
  "completed",
  "cancelled",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

const LABELS: Record<OrderStatus, string> = {
  pending: "Pending",
  received: "Received",
  confirmed: "Confirmed",
  preparing: "Preparing",
  ready: "Ready",
  served: "Served",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  completed: "Completed",
  cancelled: "Cancelled",
};

const TONES: Record<OrderStatus, string> = {
  pending: "bg-muted text-muted-foreground",
  received: "bg-accent-2/15 text-accent-2",
  confirmed: "bg-accent-2/15 text-accent-2",
  preparing: "bg-accent/15 text-accent",
  ready: "bg-accent-3/25 text-warning",
  served: "bg-success/15 text-success",
  out_for_delivery: "bg-accent/15 text-accent",
  delivered: "bg-success/15 text-success",
  completed: "bg-success/15 text-success",
  cancelled: "bg-danger/15 text-danger",
};

/** Status is always conveyed by text, never colour alone. */
export function StatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-3 py-1 text-sm font-medium",
        TONES[status],
        className,
      )}
    >
      {LABELS[status]}
    </span>
  );
}
