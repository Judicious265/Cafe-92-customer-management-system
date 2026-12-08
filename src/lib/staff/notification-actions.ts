"use server";

import { allow } from "@/lib/auth/rate-limit";
import { createClient } from "@/lib/supabase/server";
import type { NotificationList } from "./notifications";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The signed-in employee's notifications. The database decides which ones are theirs. */
export async function listNotificationsAction(): Promise<NotificationList | { error: string }> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return { error: "signed-out" };
  if (!(await allow(`notif:list:${user.id}`, 90, 60))) return { error: "slow-down" };
  const { data, error } = await sb.rpc("my_notifications", { p_limit: 30 });
  if (error || !data) return { error: "unavailable" };
  return data as NotificationList;
}

/** Marks notifications as read. No ids means all of the employee's own. */
export async function ackNotificationsAction(ids?: string[]): Promise<{ ok: boolean }> {
  const clean = ids?.filter((i) => UUID.test(i)).slice(0, 100);
  if (ids && (!clean || clean.length === 0)) return { ok: false };
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return { ok: false };
  if (!(await allow(`notif:ack:${user.id}`, 60, 60))) return { ok: false };
  const { error } = await sb.rpc("ack_notifications", { p_ids: clean ?? null });
  return { ok: !error };
}
