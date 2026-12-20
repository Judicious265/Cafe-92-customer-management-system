/** Horizontal bars with the numbers written out, so the chart is readable without colour or a mouse. */
export function BarList({ rows, format = (n) => String(n), label }: { rows: { label: string; value: number; note?: string }[]; format?: (n: number) => string; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">Nothing in this period.</p>;
  return (
    <ul aria-label={label} className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(6rem,34%)_1fr_auto] items-center gap-2 text-sm">
          <span className="truncate" title={r.label}>{r.label}</span>
          <span className="h-3 rounded bg-muted" aria-hidden="true"><span className="block h-3 rounded bg-primary" style={{ width: `${Math.max(r.value > 0 ? 2 : 0, (r.value / max) * 100)}%` }} /></span>
          <span className="tabular-nums">{format(r.value)}{r.note ? <span className="text-muted-foreground"> · {r.note}</span> : null}</span>
        </li>
      ))}
    </ul>
  );
}
