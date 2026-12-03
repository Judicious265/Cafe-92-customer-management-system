import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ChangePhoneForm,
  ChangeSecretForm,
  LogoutButton,
  ProfileForm,
  VerifyPhone,
} from "@/components/auth/account-forms";
import { Card, CardContent } from "@/components/ui/card";
import { StatusBadge, type OrderStatus } from "@/components/ui/status-badge";
import { getCurrentCustomer } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "My account", robots: { index: false, follow: false } };

type OrderRow = {
  id: string;
  order_number: string;
  type: "dine_in" | "delivery";
  status: OrderStatus;
  total: string | number;
  created_at: string;
  order_items: { item_name: string; quantity: number }[];
};

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Blantyre" });

async function AccountContent({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const [me, params] = await Promise.all([getCurrentCustomer(), searchParams]);
  if (!me) redirect("/login?next=/account");

  // Server-side, scoped to the verified session's own customer id: customers can only ever see their own orders.
  const { data } = await createAdminClient()
    .from("orders")
    .select("id, order_number, type, status, total, created_at, order_items(item_name, quantity)")
    .eq("customer_id", me.id)
    .order("created_at", { ascending: false })
    .limit(30);
  const orders = (data ?? []) as OrderRow[];

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-10 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-4xl font-semibold">{me.preferred_name || me.nickname}</h1>
          <p className="mt-1 text-muted-foreground">
            Nickname <span className="font-medium text-foreground">{me.nickname}</span> · Customer ID{" "}
            <span className="font-mono text-foreground">{me.customer_code}</span>
          </p>
        </div>
        <LogoutButton />
      </header>

      {params.welcome && (
        <p role="status" className="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-success">
          Welcome to Cafe 92! Your account is ready.
          {!me.phone_verified && " Verify your phone below so you can reset your PIN or password later."}
        </p>
      )}

      <section aria-labelledby="orders" className="flex flex-col gap-4">
        <h2 id="orders" className="text-2xl font-semibold">
          Your orders
        </h2>
        {orders.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
            You have not placed any orders yet.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {orders.map((o) => (
              <li key={o.id}>
                <Card>
                  <CardContent className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm"><Link href={`/order/${o.order_number}`} className="underline">{o.order_number}</Link></p>
                      <p className="font-medium">
                        {o.type === "delivery" ? "Delivery" : "Dine-in"} · {dateFormat.format(new Date(o.created_at))}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {o.order_items.map((i) => `${i.quantity} × ${i.item_name}`).join(", ")}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-2">
                      <StatusBadge status={o.status} />
                      <p className="font-semibold">{formatMWK(o.total)}</p>
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="profile" className="flex flex-col gap-4">
        <h2 id="profile" className="text-2xl font-semibold">
          Profile
        </h2>
        <Card>
          <CardContent className="flex flex-col gap-6">
            <ProfileForm preferredName={me.preferred_name ?? ""} />
            <div>
              <p className="text-sm font-medium">Mobile number</p>
              <p className="mt-1 flex items-center gap-3">
                <span>{me.phone}</span>
                <span
                  className={`rounded-full px-3 py-1 text-sm font-medium ${me.phone_verified ? "bg-success/15 text-success" : "bg-warning/15 text-warning"}`}
                >
                  {me.phone_verified ? "Verified" : "Not verified"}
                </span>
              </p>
            </div>
          </CardContent>
        </Card>
        {!me.phone_verified && (
          <Card>
            <CardContent>
              <h3 className="mb-1 font-sans text-lg font-semibold">Verify your phone</h3>
              <p className="mb-4 text-sm text-muted-foreground">
                Only verified numbers can be used to reset a forgotten PIN or password.
              </p>
              <VerifyPhone />
            </CardContent>
          </Card>
        )}
      </section>

      <section aria-labelledby="security" className="flex flex-col gap-4">
        <h2 id="security" className="text-2xl font-semibold">
          Security
        </h2>
        <Card>
          <CardContent>
            <h3 className="mb-4 font-sans text-lg font-semibold">Change PIN or password</h3>
            <ChangeSecretForm />
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <h3 className="mb-4 font-sans text-lg font-semibold">Change mobile number</h3>
            <ChangePhoneForm />
          </CardContent>
        </Card>
      </section>
    </main>
  );
}

export default function AccountPage({ searchParams }: PageProps<"/account">) {
  return (
    <Suspense fallback={<div aria-busy="true" className="mx-auto h-96 w-full max-w-3xl animate-pulse rounded-lg bg-muted" />}>
      <AccountContent searchParams={searchParams} />
    </Suspense>
  );
}
