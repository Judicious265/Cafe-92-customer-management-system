import "server-only";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

export type DeliveryZone = { id: string; name: string; fee: number };

/** Active delivery areas with their current fee (view delivery_zones_public). Areas with no fee set are not offered. */
export async function getDeliveryZones(): Promise<DeliveryZone[]> {
  await connection();
  const { data, error } = await createAdminClient().from("delivery_zones_public").select("id, name, fee").order("name");
  if (error || !data) return [];
  return data.filter((z) => z.fee !== null).map((z) => ({ id: z.id, name: z.name, fee: Number(z.fee) }));
}

/** Looks up an active table by its QR token (used by the dine-in checkout). */
export async function getTableByToken(token: string): Promise<{ label: string } | null> {
  if (!token || token.length > 100) return null;
  const { data } = await createAdminClient().from("tables").select("label").eq("qr_token", token).eq("is_active", true).maybeSingle();
  return data ? { label: data.label as string } : null;
}
