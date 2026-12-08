import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AdminNav } from "@/components/staff/admin-nav";
import { saveSettingsAction } from "@/lib/staff/admin-actions";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Settings" };

type Obj = Record<string, string>;
const DEFAULT_DELAYS = { pending: 5, received: 5, confirmed: 5, preparing: 25, ready: 10, out_for_delivery: 45 };
const DELAY_LABELS: Record<string, string> = {
  pending: "New order not yet accepted", received: "Accepted but not confirmed", confirmed: "Confirmed but not started",
  preparing: "Being prepared", ready: "Ready but not collected or served", out_for_delivery: "Out for delivery",
};

function Card({ id, title, help, children }: { id: string; title: string; help?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-lg border border-border bg-surface p-4">
      <h2 id={id} className="text-lg font-semibold">{title}</h2>
      {help && <p className="mb-3 text-sm text-muted-foreground">{help}</p>}
      {children}
    </section>
  );
}

export default async function SettingsPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const { data } = await sb.from("restaurant_settings").select("key, value");
  const s = Object.fromEntries(((data ?? []) as { key: string; value: unknown }[]).map((r) => [r.key, r.value]));
  const info = (s.restaurant_info ?? {}) as Obj; const contact = (s.contact_info ?? {}) as Obj; const social = (s.social_links ?? {}) as Obj;
  const hours = Object.entries((s.operating_hours ?? {}) as Obj).map(([k, v]) => `${k}: ${v}`).join("\n");
  const pay = (s.payment_instructions ?? {}) as Obj;
  const delays = { ...DEFAULT_DELAYS, ...((s.delay_thresholds ?? {}) as Record<string, number>) };
  const alcohol = typeof s.alcohol_notice === "string" ? s.alcohol_notice : "";
  const timing = s.dine_in_payment_timing === "before_meal" ? "before_meal" : "after_meal";

  return (
    <main>
      <h1 className="text-3xl font-semibold">Settings</h1>
      <AdminNav current="/staff/admin/settings" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card id="set-info" title="Restaurant details" help="Shown on the homepage and in the footer.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "restaurant" }} submitLabel="Save details" idPrefix="s-info" fields={[
            { name: "name", label: "Name", required: true, defaultValue: info.name, maxLength: 80 },
            { name: "tagline", label: "Tagline", defaultValue: info.tagline, maxLength: 200 },
            { name: "address", label: "Address", defaultValue: info.address, wide: true, maxLength: 200 },
            { name: "city", label: "City", defaultValue: info.city }, { name: "country", label: "Country", defaultValue: info.country },
          ]} />
        </Card>
        <Card id="set-contact" title="Contact" help="Phone and WhatsApp numbers, for example +265 99 123 4567.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "contact" }} submitLabel="Save contact" idPrefix="s-contact" fields={[
            { name: "phone", label: "Phone", type: "tel", defaultValue: contact.phone }, { name: "whatsapp", label: "WhatsApp", type: "tel", defaultValue: contact.whatsapp },
            { name: "email", label: "Email", type: "email", defaultValue: contact.email, wide: true },
          ]} />
        </Card>
        <Card id="set-hours" title="Opening hours" help="One line per entry, written as Days: hours.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "hours" }} submitLabel="Save hours" idPrefix="s-hours" fields={[
            { name: "hours", label: "Opening hours", type: "textarea", defaultValue: hours, help: "Example: Mon-Fri: 07:00 - 23:00" },
          ]} />
        </Card>
        <Card id="set-social" title="Social media" help="Full links starting with https://.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "social" }} submitLabel="Save links" idPrefix="s-social" fields={[
            { name: "facebook", label: "Facebook", type: "url", defaultValue: social.facebook }, { name: "instagram", label: "Instagram", type: "url", defaultValue: social.instagram },
            { name: "tiktok", label: "TikTok", type: "url", defaultValue: social.tiktok }, { name: "x", label: "X", type: "url", defaultValue: social.x },
          ]} />
        </Card>
        <Card id="set-pay" title="Payment instructions" help="What customers see on their order when they pay with mobile money or bank transfer.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "payments" }} submitLabel="Save payment instructions" idPrefix="s-pay" fields={[
            { name: "airtel_money", label: "Airtel Money", defaultValue: pay.airtel_money, wide: true, maxLength: 300, help: "For example: Send to 0991 000 000 (Cafe 92)" },
            { name: "tnm_mpamba", label: "TNM Mpamba", defaultValue: pay.tnm_mpamba, wide: true, maxLength: 300 },
            { name: "bank_transfer", label: "Bank transfer", defaultValue: pay.bank_transfer, wide: true, maxLength: 300, help: "Bank, account name and number" },
          ]} />
        </Card>
        <Card id="set-alc" title="Alcohol notice" help="Shown wherever alcohol is sold.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "alcohol" }} submitLabel="Save notice" idPrefix="s-alc" fields={[
            { name: "alcohol_notice", label: "Notice", type: "textarea", required: true, defaultValue: alcohol, maxLength: 500 },
          ]} />
        </Card>
        <Card id="set-timing" title="Dine-in payment" help="When guests at a table are expected to pay.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "timing" }} submitLabel="Save" idPrefix="s-timing" fields={[
            { name: "timing", label: "Guests pay", type: "select", required: true, defaultValue: timing, options: [{ value: "after_meal", label: "After the meal" }, { value: "before_meal", label: "When they order" }] },
          ]} />
        </Card>
        <Card id="set-delay" title="When is an order late?" help="Minutes in one stage before it appears under delayed orders on the overview.">
          <AdminForm action={saveSettingsAction} hidden={{ group: "delay" }} submitLabel="Save limits" idPrefix="s-delay"
            fields={Object.entries(DELAY_LABELS).map(([k, label]) => ({ name: k, label: `${label} (minutes)`, type: "number" as const, required: true, defaultValue: delays[k as keyof typeof delays] }))} />
        </Card>
      </div>
    </main>
  );
}
