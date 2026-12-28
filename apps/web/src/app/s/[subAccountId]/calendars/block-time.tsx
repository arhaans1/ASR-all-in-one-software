"use client";

import { Ban } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/confirm-button";
import { Button, Checkbox, Input, Label, Select } from "@/components/ui";
import { DateField } from "@/components/ui/date-field";
import { Dialog } from "@/components/ui/overlay";
import { addCalendarBlockAction, deleteCalendarBlockAction } from "./actions";

/** A blocked time in the calendar view (docs/CALENDARS.md "Blocking off time"). */
export type BlockRow = {
  id: string;
  calendarId: string | null;
  calendarName: string | null;
  userId: string | null;
  userName: string | null;
  title: string | null;
  startsAt: Date;
  endsAt: Date;
};

/** "Lunch · Asha" / "Blocked · Free consultation". */
export function blockLabel(b: BlockRow): string {
  return `${b.title || "Blocked"} · ${b.calendarName ?? b.userName ?? "Someone"}`;
}

type Draft = { target: "person" | "calendar"; userId: string; calendarId: string; title: string; date: string; endDate: string; allDay: boolean; from: string; to: string };

/**
 * "Block off time": a team member (everyone their own time; those who manage the account anyone's) or a calendar (those
 * who manage the account), for some hours on a day or whole days. Booking pages leave it out; the team can still book.
 */
export function BlockTimeButton({
  subAccountId,
  today,
  tz,
  viewerId,
  manager,
  calendars,
  people,
}: {
  subAccountId: string;
  today: string;
  tz: string;
  viewerId: string;
  manager: boolean;
  calendars: { id: string; name: string }[];
  people: { userId: string; name: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState<Draft | null>(null);
  const choosable = manager ? people : people.filter((p) => p.userId === viewerId);
  // Someone managing the account who hosts nothing here (an agency admin) starts on a calendar, not on a teammate's time.
  const hosting = choosable.some((p) => p.userId === viewerId);
  const open = () =>
    setDraft({ target: hosting || !calendars.length ? "person" : "calendar", userId: hosting ? viewerId : (choosable[0]?.userId ?? ""), calendarId: calendars[0]?.id ?? "", title: "", date: today, endDate: today, allDay: false, from: "13:00", to: "14:00" });
  const save = () => {
    if (!draft) return;
    start(async () => {
      const res = await addCalendarBlockAction(subAccountId, {
        calendarId: draft.target === "calendar" ? draft.calendarId : null,
        userId: draft.target === "person" ? draft.userId : null,
        title: draft.title,
        date: draft.date,
        endDate: draft.allDay ? draft.endDate : draft.date,
        allDay: draft.allDay,
        from: draft.from,
        to: draft.to,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success("Time blocked off. Booking pages leave it out.");
      setDraft(null);
      router.refresh();
    });
  };
  if (!choosable.length && !manager) return null;
  return (
    <>
      <Button variant="secondary" size="sm" onClick={open}>
        <Ban aria-hidden />
        Block off time
      </Button>
      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)} title="Block off time" description={`Booking pages won't offer this time. The team can still book over it. Times are in ${tz}.`}>
        {draft ? (
          <div className="space-y-4">
            {manager ? (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-ink">What to block</legend>
                <div className="flex flex-wrap gap-4 text-sm">
                  <label className="inline-flex items-center gap-2">
                    <input type="radio" name="block-target" checked={draft.target === "person"} onChange={() => setDraft({ ...draft, target: "person" })} />A team member (every calendar they're on)
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input type="radio" name="block-target" checked={draft.target === "calendar"} onChange={() => setDraft({ ...draft, target: "calendar" })} disabled={!calendars.length} />
                    One calendar
                  </label>
                </div>
              </fieldset>
            ) : null}
            {draft.target === "person" ? (
              <div className="space-y-1.5">
                <Label htmlFor="block-person">Team member</Label>
                <Select id="block-person" value={draft.userId} onChange={(e) => setDraft({ ...draft, userId: e.target.value })} disabled={!manager}>
                  {choosable.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {p.userId === viewerId ? `${p.name} (you)` : p.name}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="block-calendar">Calendar</Label>
                <Select id="block-calendar" value={draft.calendarId} onChange={(e) => setDraft({ ...draft, calendarId: e.target.value })}>
                  {calendars.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="block-title" hint="Optional, only the team sees it.">
                Title
              </Label>
              <Input id="block-title" value={draft.title} maxLength={120} placeholder="e.g. Lunch, Leave, Training" onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="block-date">{draft.allDay ? "First day" : "Date"}</Label>
                <DateField id="block-date" value={draft.date} onChange={(v) => setDraft({ ...draft, date: v, endDate: draft.endDate < v ? v : draft.endDate })} />
              </div>
              {draft.allDay ? (
                <div className="space-y-1.5">
                  <Label htmlFor="block-end-date">Last day</Label>
                  <DateField id="block-end-date" value={draft.endDate} min={draft.date} onChange={(v) => setDraft({ ...draft, endDate: v })} />
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="block-from">From</Label>
                    <Input id="block-from" type="time" className="w-32" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="block-to">Until</Label>
                    <Input id="block-to" type="time" className="w-32" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
                  </div>
                </>
              )}
            </div>
            <Checkbox label="All day" checked={draft.allDay} onChange={(e) => setDraft({ ...draft, allDay: e.currentTarget.checked, endDate: draft.date })} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDraft(null)} disabled={pending}>
                Cancel
              </Button>
              <Button onClick={save} disabled={pending || (draft.target === "person" ? !draft.userId : !draft.calendarId)}>
                Block time
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}

/** One blocked time, opened from the calendar view, with Remove for whoever may remove it. */
export function BlockDetails({ block, subAccountId, tz, canRemove, onClose }: { block: BlockRow | null; subAccountId: string; tz: string; canRemove: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const fmt = (d: Date) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
  const remove = () =>
    block &&
    start(async () => {
      const res = await deleteCalendarBlockAction(subAccountId, block.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Blocked time removed.");
      onClose();
      router.refresh();
    });
  return (
    <Dialog open={!!block} onOpenChange={(o) => !o && onClose()} title={block?.title || "Blocked time"}>
      {block ? (
        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-muted">{block.calendarId ? "Calendar" : "Team member"}</dt>
            <dd className="text-ink">{block.calendarName ?? block.userName ?? "Someone"}</dd>
            <dt className="text-muted">From</dt>
            <dd className="text-ink">{fmt(block.startsAt)}</dd>
            <dt className="text-muted">Until</dt>
            <dd className="text-ink">{fmt(block.endsAt)}</dd>
          </dl>
          <p className="text-muted">{block.calendarId ? "Booking pages for this calendar leave this time out." : "Booking pages leave this time out on every calendar this person hosts or is on."}</p>
          {canRemove ? (
            <div className="flex justify-end">
              <ConfirmButton size="sm" disabled={pending} onConfirm={remove} confirmLabel="Remove" title="Remove this blocked time?" description="Booking pages will offer this time again.">
                Remove
              </ConfirmButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
