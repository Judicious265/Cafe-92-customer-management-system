"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { requestRecoveryAction, resetSecretAction } from "@/lib/auth/actions";
import { AuthCard, FormFeedback, SECRET_HINT, SubmitButton } from "./form-parts";

export function RecoverForm() {
  const [req, requestAction] = useActionState(requestRecoveryAction, {});
  const [reset, resetAction] = useActionState(resetSecretAction, {});
  // The reset step stays in view after a failed attempt; its own state carries the identifying values.
  const identity = reset.values ?? req.values;
  const onCodeStep = req.step === "code" || reset.step === "code";
  const fe = req.fieldErrors ?? {};
  const rfe = reset.fieldErrors ?? {};

  return (
    <AuthCard
      title="Reset your PIN or password"
      intro={
        onCodeStep
          ? "Enter the code we sent by SMS and choose a new PIN or password."
          : "We will text a one-time code to the phone number on your account. Only verified numbers can be used."
      }
    >
      {!onCodeStep ? (
        <form action={requestAction} className="flex flex-col gap-4">
          <FormFeedback state={req} />
          <Input label="Nickname" name="nickname" autoComplete="username" autoCapitalize="none" required error={fe.nickname} defaultValue={req.values?.nickname} />
          <Input
            label="Mobile number on your account"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="0999 123 456"
            required
            error={fe.phone}
            defaultValue={req.values?.phone}
          />
          <SubmitButton pendingText="Sending…">Send code</SubmitButton>
        </form>
      ) : (
        <form action={resetAction} className="flex flex-col gap-4">
          <input type="hidden" name="nickname" value={identity?.nickname ?? ""} />
          <input type="hidden" name="phone" value={identity?.phone ?? ""} />
          {req.message && !reset.error && !reset.fieldErrors && (
            <p role="status" className="rounded-lg border border-border bg-muted px-4 py-3 text-sm">
              {req.message}
            </p>
          )}
          <FormFeedback state={{ error: reset.error }} />
          <Input label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required error={rfe.code} />
          <Input label="New PIN or password" name="secret" type="password" autoComplete="new-password" required error={rfe.secret} />
          <p className="-mt-2 text-sm text-muted-foreground">{SECRET_HINT}</p>
          <Input label="Confirm new PIN or password" name="confirm" type="password" autoComplete="new-password" required error={rfe.confirm} />
          <SubmitButton pendingText="Resetting…">Reset PIN/password</SubmitButton>
        </form>
      )}
      <p className="mt-6 text-sm">
        <Link href="/login" className="underline underline-offset-4">
          Back to sign in
        </Link>
      </p>
    </AuthCard>
  );
}
