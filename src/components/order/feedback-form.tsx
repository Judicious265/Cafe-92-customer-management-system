"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { submitFeedbackAction, type FeedbackState } from "@/lib/orders/actions";

export function FeedbackForm({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState<FeedbackState, FormData>(submitFeedbackAction, {});
  if (state.ok) return <p role="status" className="text-sm text-success" data-feedback-thanks>Thank you for your feedback.</p>;
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="orderId" value={orderId} />
      <fieldset>
        <legend className="text-sm font-medium">How was your order?</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n} className="flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/10">
              <input type="radio" name="rating" value={n} required className="accent-current" /> {n} {n === 1 ? "star" : "stars"}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1">
        <label htmlFor="fb-comment" className="text-sm font-medium">Comments (optional)</label>
        <textarea id="fb-comment" name="comment" maxLength={500} rows={3} className="rounded-lg border border-border bg-surface px-3 py-2" />
      </div>
      <Button type="submit" disabled={pending} className="self-start">Send feedback</Button>
      {state.error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{state.error}</p>}
    </form>
  );
}
