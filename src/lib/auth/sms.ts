export type SmsEnv = {
  AT_USERNAME?: string;
  AT_API_KEY?: string;
  AT_SENDER_ID?: string;
  AT_BASE_URL?: string;
  NODE_ENV?: string;
};

export type SmsResult =
  | { ok: true; dev?: boolean }
  | { ok: false; reason: "not_configured" | "rejected" | "network" };

const PRODUCTION_URL = "https://api.africastalking.com/version1/messaging";
const SANDBOX_URL = "https://api.sandbox.africastalking.com/version1/messaging";
// Africa's Talking per-recipient codes: 100 Processed, 101 Sent, 102 Queued.
const SUCCESS_CODES = new Set([100, 101, 102]);

/**
 * Send one SMS through Africa's Talking.
 * - Not configured, development: the message is printed to the server console so flows
 *   can be tested without an account. Never happens in production.
 * - Not configured, production: returns not_configured (nothing is logged or leaked).
 * The base URL can be overridden with AT_BASE_URL if Africa's Talking changes endpoints.
 */
export async function sendSms(
  to: string,
  message: string,
  opts: { env?: SmsEnv; fetchImpl?: typeof fetch } = {},
): Promise<SmsResult> {
  const env = opts.env ?? (process.env as SmsEnv);
  const doFetch = opts.fetchImpl ?? fetch;

  if (!env.AT_USERNAME || !env.AT_API_KEY) {
    if (env.NODE_ENV !== "production") {
      console.info(`[sms:dev] to ${to}: ${message}`);
      return { ok: true, dev: true };
    }
    return { ok: false, reason: "not_configured" };
  }

  const url = env.AT_BASE_URL ?? (env.AT_USERNAME === "sandbox" ? SANDBOX_URL : PRODUCTION_URL);
  const body = new URLSearchParams({ username: env.AT_USERNAME, to, message, bulkSMSMode: "1" });
  if (env.AT_SENDER_ID) body.set("from", env.AT_SENDER_ID);

  try {
    const res = await doFetch(url, {
      method: "POST",
      headers: {
        apiKey: env.AT_API_KEY,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, reason: "rejected" };
    const json = (await res.json()) as {
      SMSMessageData?: { Recipients?: { statusCode?: number }[] };
    };
    const recipients = json.SMSMessageData?.Recipients ?? [];
    const accepted = recipients.length > 0 && recipients.every((r) => SUCCESS_CODES.has(Number(r.statusCode)));
    return accepted ? { ok: true } : { ok: false, reason: "rejected" };
  } catch {
    return { ok: false, reason: "network" };
  }
}
