"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  changePhoneAction,
  changeSecretAction,
  logoutAction,
  sendVerifyCodeAction,
  updateProfileAction,
  verifyPhoneAction,
} from "@/lib/auth/actions";
import { FormFeedback, SECRET_HINT, SubmitButton } from "./form-parts";

export function ProfileForm({ preferredName }: { preferredName: string }) {
  const [state, action] = useActionState(updateProfileAction, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <FormFeedback state={state} />
      <Input
        label="Preferred name"
        name="preferredName"
        autoComplete="given-name"
        defaultValue={preferredName}
        error={state.fieldErrors?.preferredName}
      />
      <SubmitButton variant="outline" pendingText="Saving…" className="self-start">
        Save
      </SubmitButton>
    </form>
  );
}

export function VerifyPhone() {
  const [sent, sendAction] = useActionState(async () => sendVerifyCodeAction(), {});
  const [checked, checkAction] = useActionState(verifyPhoneAction, {});
  return (
    <div className="flex flex-col gap-4">
      <form action={sendAction} className="flex flex-col gap-3">
        <FormFeedback state={sent} />
        <SubmitButton variant="outline" pendingText="Sending…" className="self-start">
          Text me a code
        </SubmitButton>
      </form>
      <form action={checkAction} className="flex flex-col gap-3">
        <FormFeedback state={checked} />
        <Input label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required error={checked.fieldErrors?.code} />
        <SubmitButton pendingText="Checking…" className="self-start">
          Verify
        </SubmitButton>
      </form>
    </div>
  );
}

export function ChangePhoneForm() {
  const [state, action] = useActionState(changePhoneAction, {});
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="flex flex-col gap-3">
      <FormFeedback state={state} />
      <Input label="New mobile number" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0999 123 456" required error={fe.phone} />
      <Input label="Current PIN or password" name="current" type="password" autoComplete="current-password" required error={fe.current} />
      <SubmitButton variant="outline" pendingText="Saving…" className="self-start">
        Change number
      </SubmitButton>
    </form>
  );
}

export function ChangeSecretForm() {
  const [state, action] = useActionState(changeSecretAction, {});
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="flex flex-col gap-3">
      <FormFeedback state={state} />
      <Input label="Current PIN or password" name="current" type="password" autoComplete="current-password" required error={fe.current} />
      <Input label="New PIN or password" name="secret" type="password" autoComplete="new-password" required error={fe.secret} />
      <p className="-mt-1 text-sm text-muted-foreground">{SECRET_HINT}</p>
      <Input label="Confirm new PIN or password" name="confirm" type="password" autoComplete="new-password" required error={fe.confirm} />
      <SubmitButton variant="outline" pendingText="Saving…" className="self-start">
        Change PIN/password
      </SubmitButton>
    </form>
  );
}

export function LogoutButton() {
  return (
    <form action={logoutAction}>
      <Button type="submit" variant="outline">
        Sign out
      </Button>
    </form>
  );
}
