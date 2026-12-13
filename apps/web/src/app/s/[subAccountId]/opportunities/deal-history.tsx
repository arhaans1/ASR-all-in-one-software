"use client";

import { History } from "lucide-react";
import { useEffect, useState } from "react";
import { dealHistoryAction, type DealHistoryRow } from "./actions";

const when = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * The deal window's "History" (docs/CONTACTS.md "Deal history"): when the deal was added and each change of stage,
 * pipeline, value, owner or status, newest first, with who made it ("Automatic" for automations, imports and forms).
 * Loaded when the window opens.
 */
export function DealHistory({ subAccountId, dealId }: { subAccountId: string; dealId: string }) {
  const [rows, setRows] = useState<DealHistoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void dealHistoryAction(subAccountId, dealId).then((r) => {
      if (!live) return;
      if (r.ok) setRows(r.data);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [subAccountId, dealId]);

  return (
    <section className="border-t border-line pt-4" aria-labelledby="deal-history" data-deal-history>
      <h3 id="deal-history" className="mb-2 flex items-center gap-1.5 text-sm font-medium text-ink">
        <History className="size-4 text-muted" /> History
      </h3>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {!rows && !error ? <p className="text-sm text-muted">Loading…</p> : null}
      {rows && !rows.length ? <p className="text-sm text-muted">No changes yet.</p> : null}
      {rows?.length ? (
        <ol className="space-y-2">
          {[...rows].reverse().map((r) => (
            <li key={r.id} className="text-sm">
              <p className="text-ink">{r.text}</p>
              <p className="text-xs text-muted">
                <time dateTime={r.at}>{when.format(new Date(r.at))}</time> · {r.by ?? "Automatic"}
              </p>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
