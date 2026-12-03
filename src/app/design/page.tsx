import type { Metadata } from "next";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ORDER_STATUSES, StatusBadge } from "@/components/ui/status-badge";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Design system" };

export default function DesignPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-10 px-6 py-12">
      <h1 className="text-4xl font-semibold">Design system</h1>

      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">Buttons</h2>
        <div className="flex flex-wrap gap-3">
          <Button>Order now</Button>
          <Button variant="accent">Order for delivery</Button>
          <Button variant="outline">View menu</Button>
          <Button variant="ghost">Cancel</Button>
          <Button variant="danger">Cancel order</Button>
          <Button size="lg">Mark as ready</Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">Form fields</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Nickname" placeholder="e.g. Chikondi" />
          <Input label="Phone number" defaultValue="08" error="Enter a valid Malawi phone number" />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">Order statuses</h2>
        <div className="flex flex-wrap gap-2">
          {ORDER_STATUSES.map((s) => (
            <StatusBadge key={s} status={s} />
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-2xl">Order card</h2>
        <Card>
          <CardContent className="flex items-center justify-between gap-4">
            <div>
              <p className="font-mono text-sm text-muted-foreground">C92-20261202-0001</p>
              <p className="font-medium">Table 4 · Chikondi</p>
              <p className="text-sm text-muted-foreground">2 × Chicken &amp; chips · {formatMWK(18500)}</p>
            </div>
            <StatusBadge status="preparing" />
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
