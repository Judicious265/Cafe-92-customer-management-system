import "server-only";
import { cookies } from "next/headers";
import { getTableByToken } from "@/lib/data/orders";

/** Set when a customer scans a table's QR code (/t/<token>). Lasts about one sitting. */
export const TABLE_COOKIE = "c92_table";
export const TABLE_COOKIE_MAX_AGE = 12 * 60 * 60;

/** The table the visitor is sitting at, if they arrived through a valid QR code. */
export async function getTableContext(): Promise<{ token: string; label: string } | null> {
  const token = (await cookies()).get(TABLE_COOKIE)?.value;
  if (!token) return null;
  const table = await getTableByToken(token);
  return table ? { token, label: table.label } : null;
}
