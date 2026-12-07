"use client";

import { ArrowDown, ArrowUp, SlidersHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { saveDashboardAction } from "./actions";

type Slot = { key: string; label: string; shown: boolean };

/** Show, hide and reorder the Dashboard's widgets (saved for this person). */
export function CustomizeDashboard({
  subAccountId,
  slots,
}: {
  subAccountId: string;
  slots: Slot[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(slots);
  const [pending, start] = useTransition();
  const move = (i: number, by: number) =>
    setList((l) => {
      const next = [...l];
      const [x] = next.splice(i, 1);
      next.splice(i + by, 0, x!);
      return next;
    });
  const save = () =>
    start(async () => {
      const r = await saveDashboardAction(
        subAccountId,
        list.map(({ key, shown }) => ({ key, shown })),
      );
      if (!r.ok) return void toast.error(r.error);
      toast.success("Dashboard saved.");
      setOpen(false);
      router.refresh();
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setList(slots);
      }}
      title="Customize dashboard"
      description="Choose which widgets show and their order. Only you see this layout."
      trigger={
        <Button variant="secondary">
          <SlidersHorizontal /> Customize
        </Button>
      }
    >
      <ul
        className="divide-y divide-line rounded-xl border border-line"
        data-dashboard-customize=""
      >
        {list.map((s, i) => (
          <li key={s.key} className="flex items-center gap-3 px-3 py-2">
            <label className="flex flex-1 items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={s.shown}
                onChange={(e) =>
                  setList((l) =>
                    l.map((x) =>
                      x.key === s.key ? { ...x, shown: e.target.checked } : x,
                    ),
                  )
                }
                aria-label={`Show ${s.label}`}
              />
              {s.label}
            </label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={i === 0}
              onClick={() => move(i, -1)}
              aria-label={`Move ${s.label} up`}
            >
              <ArrowUp />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={i === list.length - 1}
              onClick={() => move(i, 1)}
              aria-label={`Move ${s.label} down`}
            >
              <ArrowDown />
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button type="button" onClick={save} disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </Dialog>
  );
}
