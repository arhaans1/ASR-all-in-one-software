"use client";

import { RAIL_BOX_LABELS, type RailItem } from "@asr/core/community-rail";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui";

/** The right rail's boxes in order, each shown or hidden; sent with the form as JSON in `rail`. */
export function RailOrder({ initial }: { initial: RailItem[] }) {
  const [items, setItems] = useState(initial);
  const move = (i: number, by: -1 | 1) =>
    setItems((list) => {
      const next = [...list];
      const [x] = next.splice(i, 1);
      next.splice(i + by, 0, x!);
      return next;
    });
  return (
    <>
      <input type="hidden" name="rail" value={JSON.stringify(items)} />
      <ol className="divide-y divide-line rounded-lg border border-line" data-testid="rail-order">
        {items.map((x, i) => (
          <li key={x.key} data-rail-box={x.key} className="flex items-center gap-2 px-3 py-2">
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-sm text-ink">
              <input type="checkbox" checked={x.show} onChange={(e) => setItems((list) => list.map((y) => (y.key === x.key ? { ...y, show: e.target.checked } : y)))} className="size-4" />
              <span className={x.show ? "" : "text-muted line-through"}>{RAIL_BOX_LABELS[x.key]}</span>
            </label>
            <Button type="button" size="sm" variant="ghost" disabled={i === 0} aria-label={`Move ${RAIL_BOX_LABELS[x.key]} up`} onClick={() => move(i, -1)}>
              <ArrowUp />
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={i === items.length - 1} aria-label={`Move ${RAIL_BOX_LABELS[x.key]} down`} onClick={() => move(i, 1)}>
              <ArrowDown />
            </Button>
          </li>
        ))}
      </ol>
    </>
  );
}
