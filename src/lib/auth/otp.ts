import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MINUTES, getAuthSecret } from "./config";
import { hashOtp, newOtpCode, safeEqualHex } from "./tokens";

export type OtpPurpose = "verify_phone" | "recover";

/** Issue a fresh code, invalidating any earlier unused one for the same purpose. */
export async function issueOtp(customerId: string, purpose: OtpPurpose, phone: string): Promise<string> {
  const db = createAdminClient();
  await db
    .from("phone_otps")
    .update({ consumed_at: new Date().toISOString() })
    .eq("customer_id", customerId)
    .eq("purpose", purpose)
    .is("consumed_at", null);

  const code = newOtpCode();
  const { error } = await db.from("phone_otps").insert({
    customer_id: customerId,
    purpose,
    phone,
    code_hash: hashOtp(getAuthSecret(), customerId, purpose, phone, code),
    expires_at: new Date(Date.now() + OTP_TTL_MINUTES * 60_000).toISOString(),
  });
  if (error) throw new Error(`Could not store code: ${error.message}`);
  return code;
}

/**
 * Check a submitted code. True only for the newest unexpired, unused code for this
 * customer, purpose and phone, with fewer than OTP_MAX_ATTEMPTS wrong guesses. A correct
 * code is consumed atomically so it can be used exactly once.
 */
export async function consumeOtp(
  customerId: string,
  purpose: OtpPurpose,
  phone: string,
  code: string,
): Promise<boolean> {
  const db = createAdminClient();
  const { data: otp } = await db
    .from("phone_otps")
    .select("id, code_hash, attempts")
    .eq("customer_id", customerId)
    .eq("purpose", purpose)
    .eq("phone", phone)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) return false;

  const expected = hashOtp(getAuthSecret(), customerId, purpose, phone, code);
  if (!safeEqualHex(expected, otp.code_hash)) {
    await db.from("phone_otps").update({ attempts: otp.attempts + 1 }).eq("id", otp.id);
    return false;
  }

  const { data: consumed } = await db
    .from("phone_otps")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", otp.id)
    .is("consumed_at", null)
    .select("id");
  return (consumed?.length ?? 0) === 1;
}
