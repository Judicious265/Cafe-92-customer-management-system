"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { setAvailabilityAction, setStationAction, type StaffFormState } from "@/lib/staff/actions";

type Props = { orderId: string; orderNumber: string; station: "kitchen" | "bar"; state: "pending" | "preparing" | "ready"; orderStatus: string };

export function StationActions({ orderId, orderNumber, station, state, orderStatus }: Props) {
  const [result, action, pending] = useActionState<StaffFormState, FormData>(setStationAction, {});
  const btn = (to: "preparing" | "ready", label: string, primary = true) => (
    <form action={action}>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="station" value={station} />
      <input type="hidden" name="to" value={to} />
      <Button type="submit" size="lg" variant={primary ? "primary" : "outline"} className="w-full" disabled={pending} aria-label={`${label}, order ${orderNumber}`}>{label}</Button>
    </form>
  );
  return (
    <div className="mt-3 flex flex-col gap-2">
      {result.error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{result.error}</p>}
      {state === "pending" && <>{btn("preparing", "Start preparing")}{btn("ready", "Mark ready now", false)}</>}
      {state === "preparing" && btn("ready", "Mark ready")}
      {state === "ready" && orderStatus !== "ready" && btn("preparing", "Not ready yet (undo)", false)}
    </div>
  );
}

export function AvailabilityToggle({ itemId, name, available }: { itemId: string; name: string; available: boolean }) {
  const [result, action, pending] = useActionState<StaffFormState, FormData>(setAvailabilityAction, {});
  return (
    <form action={action} className="flex items-center justify-between gap-3">
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="available" value={available ? "false" : "true"} />
      <span className={available ? "" : "text-muted-foreground line-through"}>{name}</span>
      <Button type="submit" size="sm" variant="outline" disabled={pending} aria-label={`${available ? "Mark unavailable" : "Make available"}: ${name}`}>
        {available ? "Out of stock" : "Back in stock"}
      </Button>
      {result.error && <span role="alert" className="text-xs text-danger">{result.error}</span>}
    </form>
  );
}
