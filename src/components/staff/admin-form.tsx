"use client";

import { useActionState } from "react";
import { ImageUploadField } from "@/components/staff/image-upload-field";
import { Button } from "@/components/ui/button";
import type { AdminFormState, Field } from "@/lib/staff/admin-types";

const inputCls = "h-10 w-full rounded-lg border border-border bg-surface px-3";

/** One reusable form for every admin screen: labelled fields, the action's error or success message, nothing else. */
export function AdminForm({
  action, fields, submitLabel, hidden, idPrefix, variant = "primary", ariaLabel,
}: {
  action: (prev: AdminFormState, fd: FormData) => Promise<AdminFormState>;
  fields: Field[];
  submitLabel: string;
  hidden?: Record<string, string>;
  idPrefix: string;
  variant?: "primary" | "outline";
  ariaLabel?: string;
}) {
  const [state, formAction, pending] = useActionState<AdminFormState, FormData>(action, {});
  return (
    <form action={formAction} aria-label={ariaLabel ?? submitLabel} className="grid gap-3 sm:grid-cols-2">
      {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {fields.map((f) => {
        const id = `${idPrefix}-${f.name}`;
        const wide = f.wide || f.type === "textarea";
        if (f.type === "image") {
          return <ImageUploadField key={f.name} name={f.name} label={f.label} kind={f.imageKind ?? "menu"} defaultValue={f.defaultValue == null ? "" : String(f.defaultValue)} help={f.help} focal={f.focal} />;
        }
        if (f.type === "checkbox") {
          return (
            <div key={f.name} className={`flex items-center gap-2 ${wide ? "sm:col-span-2" : ""}`}>
              <input id={id} name={f.name} type="checkbox" defaultChecked={Boolean(f.defaultValue)} className="h-5 w-5" />
              <label htmlFor={id} className="text-sm font-medium">{f.label}</label>
            </div>
          );
        }
        return (
          <div key={f.name} className={`flex flex-col gap-1 ${wide ? "sm:col-span-2" : ""}`}>
            <label htmlFor={id} className="text-sm font-medium">{f.label}</label>
            {f.type === "textarea" ? (
              <textarea id={id} name={f.name} rows={4} defaultValue={String(f.defaultValue ?? "")} required={f.required} maxLength={f.maxLength}
                aria-describedby={f.help ? `${id}-h` : undefined} className="rounded-lg border border-border bg-surface px-3 py-2" />
            ) : f.type === "select" ? (
              <select id={id} name={f.name} defaultValue={String(f.defaultValue ?? "")} required={f.required} className={inputCls}>
                {!f.required && <option value="">None</option>}
                {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : (
              <input id={id} name={f.name} type={f.type ?? "text"} defaultValue={f.defaultValue == null ? "" : String(f.defaultValue)}
                required={f.required} maxLength={f.maxLength} step={f.step} autoComplete="off"
                inputMode={f.type === "number" ? "decimal" : undefined} aria-describedby={f.help ? `${id}-h` : undefined} className={inputCls} />
            )}
            {f.help && <p id={`${id}-h`} className="text-xs text-muted-foreground">{f.help}</p>}
          </div>
        );
      })}
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Button type="submit" variant={variant} disabled={pending} className="sm:w-fit">{submitLabel}</Button>
        {state.error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{state.error}</p>}
        {state.ok && <p role="status" className="rounded-lg bg-success/10 px-3 py-2 text-sm text-success" data-saved>{state.message ?? "Saved."}</p>}
      </div>
    </form>
  );
}
