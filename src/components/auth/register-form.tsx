"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { registerAction } from "@/lib/auth/actions";
import { AuthCard, FormFeedback, SECRET_HINT, SubmitButton } from "./form-parts";

export function RegisterForm() {
  const [state, action] = useActionState(registerAction, {});
  const params = useSearchParams();
  const fe = state.fieldErrors ?? {};

  return (
    <AuthCard title="Create your account" intro="No email needed. Pick a nickname and add your phone number.">
      <form action={action} className="flex flex-col gap-4">
        <input type="hidden" name="next" value={params.get("next") ?? ""} />
        <FormFeedback state={state} />
        <Input
          label="Nickname"
          name="nickname"
          autoComplete="username"
          autoCapitalize="none"
          required
          error={fe.nickname}
          defaultValue={state.values?.nickname}
        />
        <Input
          label="Mobile number"
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="0999 123 456"
          required
          error={fe.phone}
          defaultValue={state.values?.phone}
        />
        <Input
          label="Preferred name (optional)"
          name="preferredName"
          autoComplete="given-name"
          error={fe.preferredName}
          defaultValue={state.values?.preferredName}
        />
        <Input label="PIN or password" name="secret" type="password" autoComplete="new-password" required error={fe.secret} />
        <p className="-mt-2 text-sm text-muted-foreground">{SECRET_HINT}</p>
        <Input label="Confirm PIN or password" name="confirm" type="password" autoComplete="new-password" required error={fe.confirm} />
        <SubmitButton pendingText="Creating account…">Create account</SubmitButton>
      </form>
      <p className="mt-6 text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-primary underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </AuthCard>
  );
}
