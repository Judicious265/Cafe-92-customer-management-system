"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { LOCKOUT_MINUTES, MAX_FAILED_LOGINS } from "./config";
import { consumeOtp, issueOtp } from "./otp";
import { normalizeMalawiPhone } from "./phone";
import { allow, clientIp } from "./rate-limit";
import { dummyHash, hashSecret, verifySecret } from "./secret";
import { createSession, destroySession, getCurrentCustomer, revokeAllSessions } from "./session";
import { sendSms } from "./sms";
import type { FormState } from "./types";
import {
  safeNextPath,
  validateNickname,
  validateOtp,
  validatePreferredName,
  validateSecret,
} from "./validators";

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();
const raw = (fd: FormData, key: string) => String(fd.get(key) ?? ""); // secrets are never trimmed

const GENERIC_BAD_LOGIN = "Nickname or PIN/password is incorrect.";
const BUSY = "Too many attempts. Please wait a while and try again.";
const SOMETHING_WRONG = "Something went wrong on our side. Please try again.";
const SIGN_IN_AGAIN = "Please sign in again to continue.";

type CustomerRow = {
  id: string;
  phone: string;
  phone_verified: boolean;
  credential_hash: string;
  failed_attempts: number;
  locked_until: string | null;
};

async function findByNickname(nickname: string): Promise<CustomerRow | null> {
  const { data } = await createAdminClient()
    .from("customers")
    .select("id, phone, phone_verified, credential_hash, failed_attempts, locked_until")
    .eq("nickname_lower", nickname.toLowerCase())
    .maybeSingle();
  return (data as CustomerRow | null) ?? null;
}

// --------------------------------------------------------------------------------------
// Register
// --------------------------------------------------------------------------------------
export async function registerAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const nickname = text(fd, "nickname");
  const phone = normalizeMalawiPhone(text(fd, "phone"));
  const preferredName = text(fd, "preferredName");
  const secret = raw(fd, "secret");
  const confirm = raw(fd, "confirm");
  const next = safeNextPath(text(fd, "next"));
  const values = { nickname, phone: text(fd, "phone"), preferredName }; // refilled on error; never includes secrets

  const fieldErrors: Record<string, string> = {};
  const nickErr = validateNickname(nickname);
  if (nickErr) fieldErrors.nickname = nickErr;
  if (!phone) fieldErrors.phone = "Enter a Malawi mobile number, for example 0999 123 456.";
  const secretErr = validateSecret(secret, nickname);
  if (secretErr) fieldErrors.secret = secretErr;
  else if (secret !== confirm) fieldErrors.confirm = "The two entries do not match.";
  const nameErr = validatePreferredName(preferredName);
  if (nameErr) fieldErrors.preferredName = nameErr;
  if (Object.keys(fieldErrors).length) return { fieldErrors, values };

  if (!(await allow(`register:ip:${await clientIp()}`, 5, 3600))) return { error: BUSY, values };

  const { data, error } = await createAdminClient()
    .from("customers")
    .insert({
      nickname,
      preferred_name: preferredName || null,
      phone,
      credential_hash: await hashSecret(secret),
    })
    .select("id")
    .single();

  if (error) {
    if (error.code === "23505") return { fieldErrors: { nickname: "That nickname is already taken." }, values };
    console.error("register failed", error.message);
    return { error: SOMETHING_WRONG, values };
  }

  await createSession(data.id);
  redirect(next ?? "/account?welcome=1");
}

// --------------------------------------------------------------------------------------
// Login / logout
// --------------------------------------------------------------------------------------
export async function loginAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const nickname = text(fd, "nickname");
  const secret = raw(fd, "secret");
  const next = safeNextPath(text(fd, "next"));
  const values = { nickname };
  if (!nickname || !secret) return { error: GENERIC_BAD_LOGIN, values };

  const ip = await clientIp();
  if (
    !(await allow(`login:ip:${ip}`, 30, 600)) ||
    !(await allow(`login:nick:${nickname.toLowerCase()}`, 10, 900))
  ) {
    return { error: BUSY, values };
  }

  const customer = await findByNickname(nickname);
  if (customer?.locked_until && new Date(customer.locked_until) > new Date()) {
    return { error: `Too many wrong attempts. Try again in ${LOCKOUT_MINUTES} minutes, or reset your PIN/password.`, values };
  }

  // Always do one full hash verification so unknown nicknames cost the same time as wrong PINs.
  const valid = await verifySecret(customer?.credential_hash ?? (await dummyHash()), secret);

  if (!customer || !valid) {
    if (customer) {
      const attempts = customer.failed_attempts + 1;
      const lock = attempts >= MAX_FAILED_LOGINS;
      await createAdminClient()
        .from("customers")
        .update({
          failed_attempts: lock ? 0 : attempts,
          locked_until: lock ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000).toISOString() : null,
        })
        .eq("id", customer.id);
    }
    return { error: GENERIC_BAD_LOGIN, values };
  }

  if (customer.failed_attempts > 0 || customer.locked_until) {
    await createAdminClient().from("customers").update({ failed_attempts: 0, locked_until: null }).eq("id", customer.id);
  }
  await createSession(customer.id);
  redirect(next ?? "/account");
}

export async function logoutAction(): Promise<void> {
  await destroySession();
  redirect("/");
}

// --------------------------------------------------------------------------------------
// Account recovery by SMS (two steps). The first step never reveals whether an account exists.
// --------------------------------------------------------------------------------------
export async function requestRecoveryAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const nickname = text(fd, "nickname");
  const phone = normalizeMalawiPhone(text(fd, "phone"));
  const fieldErrors: Record<string, string> = {};
  if (validateNickname(nickname)) fieldErrors.nickname = "Enter your nickname.";
  if (!phone) fieldErrors.phone = "Enter the Malawi mobile number on your account.";
  if (Object.keys(fieldErrors).length || !phone) return { fieldErrors, values: { nickname, phone: text(fd, "phone") } };

  if (
    !(await allow(`recover:ip:${await clientIp()}`, 10, 3600)) ||
    !(await allow(`recover:phone:${phone}`, 3, 3600)) ||
    !(await allow(`recover:nick:${nickname.toLowerCase()}`, 5, 3600))
  ) {
    return { error: BUSY, values: { nickname, phone } };
  }

  const customer = await findByNickname(nickname);
  if (customer && customer.phone_verified && customer.phone === phone) {
    const code = await issueOtp(customer.id, "recover", phone);
    // Send after the response so timing does not reveal whether the account exists.
    after(async () => {
      const r = await sendSms(phone, `Cafe 92: your PIN reset code is ${code}. It expires in 10 minutes. Do not share it.`);
      if (!r.ok) console.error("recovery sms failed", r.reason);
    });
  }

  return {
    step: "code",
    values: { nickname, phone },
    message: "If those details match an account with a verified phone number, we have sent a 6-digit code by SMS.",
  };
}

export async function resetSecretAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const nickname = text(fd, "nickname");
  const phone = normalizeMalawiPhone(text(fd, "phone"));
  const code = text(fd, "code");
  const secret = raw(fd, "secret");
  const confirm = raw(fd, "confirm");
  const values = { nickname, phone: phone ?? "" };
  const stay = (s: Omit<FormState, "step" | "values">): FormState => ({ ...s, step: "code", values });

  const fieldErrors: Record<string, string> = {};
  const codeErr = validateOtp(code);
  if (codeErr) fieldErrors.code = codeErr;
  const secretErr = validateSecret(secret, nickname);
  if (secretErr) fieldErrors.secret = secretErr;
  else if (secret !== confirm) fieldErrors.confirm = "The two entries do not match.";
  if (Object.keys(fieldErrors).length || !phone) return stay({ fieldErrors });

  if (
    !(await allow(`reset:ip:${await clientIp()}`, 20, 3600)) ||
    !(await allow(`reset:nick:${nickname.toLowerCase()}`, 10, 3600))
  ) {
    return stay({ error: BUSY });
  }

  const BAD_CODE = "That code is incorrect or has expired. You can request a new one.";
  const customer = await findByNickname(nickname);
  if (!customer || customer.phone !== phone || !customer.phone_verified) return stay({ error: BAD_CODE });

  const credentialHash = await hashSecret(secret); // before consuming the code, so a hashing failure wastes nothing
  if (!(await consumeOtp(customer.id, "recover", phone, code))) return stay({ error: BAD_CODE });

  await createAdminClient()
    .from("customers")
    .update({ credential_hash: credentialHash, failed_attempts: 0, locked_until: null })
    .eq("id", customer.id);
  await revokeAllSessions(customer.id);
  redirect("/login?reset=1");
}

// --------------------------------------------------------------------------------------
// Account: phone verification, profile, phone change, PIN/password change
// --------------------------------------------------------------------------------------
export async function sendVerifyCodeAction(): Promise<FormState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: SIGN_IN_AGAIN };
  if (me.phone_verified) return { message: "Your phone number is already verified." };

  if (!(await allow(`verify:cust:${me.id}`, 3, 3600)) || !(await allow(`sms:phone:${me.phone}`, 5, 3600))) {
    return { error: BUSY };
  }
  const code = await issueOtp(me.id, "verify_phone", me.phone);
  const r = await sendSms(me.phone, `Cafe 92: your verification code is ${code}. It expires in 10 minutes.`);
  if (!r.ok) {
    return {
      error:
        r.reason === "not_configured"
          ? "SMS is not set up yet, so we cannot send a code right now."
          : "We could not send the SMS. Please try again shortly.",
    };
  }
  return { message: "We have sent a 6-digit code to your phone." };
}

export async function verifyPhoneAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: SIGN_IN_AGAIN };
  const code = text(fd, "code");
  const codeErr = validateOtp(code);
  if (codeErr) return { fieldErrors: { code: codeErr } };
  if (!(await allow(`verifycheck:cust:${me.id}`, 10, 3600))) return { error: BUSY };

  if (!(await consumeOtp(me.id, "verify_phone", me.phone, code))) {
    return { error: "That code is incorrect or has expired. Request a new one." };
  }
  await createAdminClient().from("customers").update({ phone_verified: true }).eq("id", me.id);
  revalidatePath("/", "layout"); // refresh the page so the badge and cards update immediately
  return { message: "Phone number verified." };
}

export async function updateProfileAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: SIGN_IN_AGAIN };
  const preferredName = text(fd, "preferredName");
  const err = validatePreferredName(preferredName);
  if (err) return { fieldErrors: { preferredName: err } };

  const { error } = await createAdminClient()
    .from("customers")
    .update({ preferred_name: preferredName || null })
    .eq("id", me.id);
  if (error) return { error: SOMETHING_WRONG };
  revalidatePath("/", "layout"); // header and heading show the new name straight away
  return { message: "Profile updated." };
}

/** Re-checks the customer's current PIN/password, rate limited. Used before sensitive changes. */
async function confirmCurrentSecret(customerId: string, current: string): Promise<boolean> {
  if (!(await allow(`reauth:cust:${customerId}`, 10, 900))) return false;
  const { data } = await createAdminClient().from("customers").select("credential_hash").eq("id", customerId).maybeSingle();
  return data ? verifySecret(data.credential_hash, current) : false;
}

export async function changePhoneAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: SIGN_IN_AGAIN };
  const phone = normalizeMalawiPhone(text(fd, "phone"));
  if (!phone) return { fieldErrors: { phone: "Enter a Malawi mobile number, for example 0999 123 456." } };
  if (phone === me.phone) return { fieldErrors: { phone: "That is already your number." } };
  if (!(await confirmCurrentSecret(me.id, raw(fd, "current")))) {
    return { fieldErrors: { current: "Your current PIN/password is incorrect, or too many attempts were made." } };
  }
  await createAdminClient().from("customers").update({ phone, phone_verified: false }).eq("id", me.id);
  revalidatePath("/", "layout");
  return { message: "Phone number updated. Please verify it with an SMS code." };
}

export async function changeSecretAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: SIGN_IN_AGAIN };
  const secret = raw(fd, "secret");
  const confirm = raw(fd, "confirm");
  const secretErr = validateSecret(secret, me.nickname);
  if (secretErr) return { fieldErrors: { secret: secretErr } };
  if (secret !== confirm) return { fieldErrors: { confirm: "The two entries do not match." } };
  if (!(await confirmCurrentSecret(me.id, raw(fd, "current")))) {
    return { fieldErrors: { current: "Your current PIN/password is incorrect, or too many attempts were made." } };
  }

  await createAdminClient().from("customers").update({ credential_hash: await hashSecret(secret) }).eq("id", me.id);
  await revokeAllSessions(me.id); // sign out every device, including stolen ones
  await createSession(me.id); // keep this device signed in
  return { message: "PIN/password changed. Other devices have been signed out." };
}
