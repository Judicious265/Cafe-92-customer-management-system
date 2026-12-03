"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { loginAction } from "@/lib/auth/actions";
import { AuthCard, FormFeedback, SubmitButton } from "./form-parts";

export function LoginForm() {
  const [state, action] = useActionState(loginAction, {});
  const params = useSearchParams();
  const justReset = params.get("reset") === "1";

  return (
    <AuthCard title="Sign in" intro="Use your nickname and PIN or password.">
      {justReset && !state.error && (
        <p role="status" className="mb-4 rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success">
          Your PIN/password was reset. Please sign in with the new one.
        </p>
      )}
      <form action={action} className="flex flex-col gap-4">
        <input type="hidden" name="next" value={params.get("next") ?? ""} />
        <FormFeedback state={state} />
        <Input
          label="Nickname"
          name="nickname"
          autoComplete="username"
          autoCapitalize="none"
          required
          defaultValue={state.values?.nickname}
        />
        <Input label="PIN or password" name="secret" type="password" autoComplete="current-password" required />
        <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
      </form>
      <div className="mt-6 flex flex-col gap-2 text-sm">
        <Link href="/recover" className="underline underline-offset-4">
          Forgot your PIN or password?
        </Link>
        <p className="text-muted-foreground">
          New here?{" "}
          <Link href="/register" className="font-medium text-primary underline underline-offset-4">
            Create an account
          </Link>
        </p>
      </div>
    </AuthCard>
  );
}
