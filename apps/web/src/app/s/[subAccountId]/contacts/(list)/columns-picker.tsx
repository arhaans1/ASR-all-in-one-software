"use client";

import { CONTACT_COLUMNS_MAX, contactColumnsCookie, DEFAULT_CONTACT_COLUMNS, serializeContactColumns, type ContactColumn } from "@asr/core/contact-columns";
import { ArrowDown, ArrowUp, Columns3, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";

const YEAR = 60 * 60 * 24 * 365;

/**
 * "Columns": pick which columns the contacts table shows and their order (docs/CONTACTS.md "Choose columns").
 * Saved per account in this browser (a cookie the page reads), so it's each person's own view.
 */
export function ColumnsPicker({ subAccountId, options, current }: { subAccountId: string; options: ContactColumn[]; current: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>(current);
  const [pending, startTransition] = useTransition();
  const label = new Map(options.map((o) => [o.key, o.label]));
  const rest = options.filter((o) => !chosen.includes(o.key));
  const full = chosen.length >= CONTACT_COLUMNS_MAX;

  const move = (i: number, by: -1 | 1) =>
    setChosen((c) => {
      const next = [...c];
      const [k] = next.splice(i, 1);
      next.splice(i + by, 0, k!);
      return next;
    });

  function save(keys: string[]) {
    document.cookie = `${contactColumnsCookie(subAccountId)}=${encodeURIComponent(serializeContactColumns(keys))}; path=/; max-age=${YEAR}; samesite=lax`;
    setOpen(false);
    startTransition(() => router.refresh());
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setChosen(current);
      }}
      trigger={
        <Button variant="secondary" size="sm" className="h-9" disabled={pending}>
          <Columns3 /> Columns
        </Button>
      }
      title="Columns"
      description={`Choose what the table shows, in order (up to ${CONTACT_COLUMNS_MAX}). The name always comes first. Saved for you in this browser.`}
    >
      <div className="space-y-4">
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted">Shown</p>
          {chosen.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Shown columns">
              {chosen.map((k, i) => (
                <li key={k} className="flex items-center gap-1 px-3 py-1.5 text-sm">
                  <span className="flex-1 text-ink">{label.get(k) ?? k}</span>
                  <Button size="sm" variant="ghost" aria-label={`Move ${label.get(k)} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp />
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Move ${label.get(k)} down`} disabled={i === chosen.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown />
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Hide ${label.get(k)}`} onClick={() => setChosen((c) => c.filter((x) => x !== k))}>
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Only the name.</p>
          )}
        </div>
        {rest.length ? (
          <div>
            <p className="mb-1.5 text-xs font-medium text-muted">{full ? `Hide a column to add another (up to ${CONTACT_COLUMNS_MAX}).` : "Add a column"}</p>
            <div className="flex flex-wrap gap-1.5">
              {rest.map((o) => (
                <Button key={o.key} size="sm" variant="secondary" disabled={full} onClick={() => setChosen((c) => [...c, o.key])}>
                  + {o.label}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => save([...DEFAULT_CONTACT_COLUMNS])}>
            Reset
          </Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => save(chosen)}>Save columns</Button>
        </div>
      </div>
    </Dialog>
  );
}
