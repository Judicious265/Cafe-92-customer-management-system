"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/auth/form-parts";
import { Input } from "@/components/ui/input";
import { staffLoginAction, type StaffFormState } from "@/lib/staff/actions";

export function StaffLoginForm() {
  const [state, action] = useActionState<StaffFormState, FormData>(staffLoginAction, {});
  return (
    <form action={action} className="mt-6 flex flex-col gap-4">
      {state.error && <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">{state.error}</p>}
      <Input name="email" label="Email" type="email" autoComplete="username" required />
      <Input name="password" label="Password" type="password" autoComplete="current-password" required />
      <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
    </form>
  );
}
