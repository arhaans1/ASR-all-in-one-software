import { cn } from "./ui/cn";

/**
 * Small, dependency-free charts. Single series in the brand colour (no legend: the title names
 * it), thin bars with 4px rounded tops anchored to a baseline, 2px gaps, recessive grid, and a
 * hover tooltip per bar (bigger hit area than the bar).
 */
export function DailyBars({ points, format, label, xLabel, every }: { points: { day: string; value: number }[]; format: (v: number) => string; label: string; xLabel?: (key: string) => string; every?: number }) {
  const top = Math.max(0, ...points.map((p) => p.value));
  // Bars scale to the highest day; with nothing to show there's no scale (not "₹0.01": amounts are paise).
  const max = top || 1;
  const total = points.reduce((s, p) => s + p.value, 0);
  const fmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  const dayFmt = { format: (d: Date) => fmt.format(d) };
  const name = (key: string) => (xLabel ? xLabel(key) : dayFmt.format(new Date(`${key}T00:00:00Z`)));
  const labelEvery = every ?? (points.length > 31 ? 14 : points.length > 7 ? 7 : 1);
  return (
    <figure>
      <div className="relative h-40" role="img" aria-label={`${label}: ${format(total)} in total`}>
        <div className="absolute inset-x-0 top-0 border-t border-dashed border-line" aria-hidden />
        {top > 0 ? <span className="absolute -top-2.5 right-0 bg-surface pl-1 text-[11px] text-muted tabular-nums" aria-hidden>{format(top)}</span> : null}
        <div className="absolute inset-0 flex items-end gap-[2px] border-b border-line">
          {points.map((p) => (
            <div key={p.day} className="group relative flex h-full flex-1 items-end justify-center">
              <div className={cn("w-full max-w-6 rounded-t-[4px] bg-brand transition-opacity group-hover:opacity-80", p.value === 0 && "bg-transparent")} style={{ height: `${(p.value / max) * 100}%`, minHeight: p.value ? 2 : 0 }} />
              <div className="pointer-events-none absolute bottom-full z-10 mb-1 hidden rounded-md bg-ink px-2 py-1 text-[11px] whitespace-nowrap text-surface shadow group-hover:block">
                {name(p.day)}: <b>{format(p.value)}</b>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-1 flex text-[11px] text-muted" aria-hidden>
        {/* A label may be wider than its bar on a phone: it spills over its unlabelled neighbours, and the first and last
            stay inside the chart. */}
        {points.map((p, i) => (
          <span key={p.day} className={cn("flex min-w-0 flex-1 whitespace-nowrap", i === 0 ? "justify-start" : i === points.length - 1 ? "justify-end" : "justify-center")}>{(points.length - 1 - i) % labelEvery === 0 ? name(p.day) : ""}</span>
        ))}
      </div>
      <details className="mt-2 text-xs text-muted">
        <summary className="cursor-pointer">Show as table</summary>
        <table className="mt-1 w-full">
          <tbody>{points.map((p) => <tr key={p.day}><td>{p.day}</td><td className="text-right tabular-nums">{format(p.value)}</td></tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}

/** Ranked horizontal bars (one hue), value labels in text ink. */
export function RankedBars({ rows, format }: { rows: { label: string; value: number; note?: string }[]; format: (v: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="text-sm text-muted">No data yet.</p>;
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label} title={`${r.label}: ${format(r.value)}`}>
          <div className="mb-1 flex justify-between gap-2 text-sm">
            <span className="truncate text-ink">{r.label}</span>
            <span className="shrink-0 text-muted tabular-nums">{format(r.value)}{r.note ? ` · ${r.note}` : ""}</span>
          </div>
          <div className="h-2 rounded-full bg-surface-muted"><div className="h-full rounded-full bg-brand" style={{ width: `${(r.value / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

/** Headline number with an optional change versus the previous period. */
export function StatTile({ label, value, previous, current, hint }: { label: string; value: string; previous?: number; current?: number; hint?: string }) {
  const delta = previous !== undefined && current !== undefined && previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight text-ink tabular-nums">{value}</p>
      {delta !== null ? (
        <p className={cn("mt-0.5 text-xs", delta >= 0 ? "text-success" : "text-danger")}>{delta >= 0 ? "▲" : "▼"} {Math.abs(delta)}% vs previous period</p>
      ) : hint ? (
        <p className="mt-0.5 text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * Weekday × hour heatmap (one hue, light → dark by count; empty cells in the muted surface), a hover tooltip per cell,
 * the busiest slot named under it, and a table view. `cells[day][hour]`, Monday first, in `zone` when given (named in the
 * caption). All 24 hours fit on a phone, so the busiest slot is always on screen.
 */
export function Heatmap({ cells, label, unit, zone }: { cells: number[][]; label: string; unit: string; zone?: string }) {
  const max = Math.max(0, ...cells.flat());
  const hour = (h: number) => (h === 0 ? "12am" : h < 12 ? `${h}am` : h === 12 ? "12pm" : `${h - 12}pm`);
  let best: [number, number] | null = null;
  cells.forEach((row, d) => row.forEach((n, h) => { if (n > 0 && (!best || n > cells[best[0]]![best[1]]!)) best = [d, h]; }));
  const top = best as [number, number] | null;
  return (
    <figure>
      <div role="img" aria-label={`${label}${top ? `: busiest on ${WEEKDAYS[top[0]]} at ${hour(top[1])}` : ": no activity yet"}`} className="overflow-x-auto">
        <div className="grid grid-cols-[2rem_repeat(24,minmax(0,1fr))] gap-px text-[11px] text-muted sm:min-w-[560px] sm:grid-cols-[2.5rem_repeat(24,minmax(0,1fr))] sm:gap-[2px]">
          {cells.map((row, d) => (
            <div key={d} className="contents">
              <span className="pr-1 leading-5" aria-hidden>{WEEKDAYS[d]}</span>
              {row.map((n, h) => (
                <div key={h} className="group relative h-5 rounded-[3px] bg-surface-muted">
                  {n > 0 ? <div className="absolute inset-0 rounded-[3px] bg-brand" style={{ opacity: 0.15 + 0.85 * (n / (max || 1)) }} /> : null}
                  <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md bg-ink px-2 py-1 whitespace-nowrap text-surface shadow group-hover:block">
                    {WEEKDAYS[d]} {hour(h)}: <b>{n.toLocaleString("en-IN")}</b> {unit}
                  </div>
                </div>
              ))}
            </div>
          ))}
          <span aria-hidden />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="flex min-w-0 justify-center whitespace-nowrap" aria-hidden>{h % 6 === 0 ? hour(h) : ""}</span>
          ))}
        </div>
      </div>
      <figcaption className="mt-2 text-xs text-muted">{top ? `Busiest: ${WEEKDAYS[top[0]]} around ${hour(top[1])}${zone ? ` (${zone.replace(/_/g, " ")} time)` : ""}.` : "No activity yet."}</figcaption>
      <details className="mt-2 text-xs text-muted">
        <summary className="cursor-pointer">Show as table</summary>
        <table className="mt-1 w-full">
          <tbody>
            {cells.flatMap((row, d) => row.map((n, h) => (n > 0 ? <tr key={`${d}-${h}`}><td>{WEEKDAYS[d]} {hour(h)}</td><td className="text-right tabular-nums">{n}</td></tr> : null)))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
