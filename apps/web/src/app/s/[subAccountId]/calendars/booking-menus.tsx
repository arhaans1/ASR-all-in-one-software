"use client";

import { ArrowDown, ArrowUp, ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/confirm-button";
import { CopyLink } from "@/components/copy-link";
import { Badge, Button, Card, CardHeader, Checkbox, Input, Label, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { deleteBookingMenuAction, saveBookingMenuAction } from "./actions";

type Menu = { id: string; name: string; description: string | null; calendarIds: string[]; status: "active" | "inactive" };
type Cal = { id: string; name: string; status: string };
type Draft = { id: string | null; name: string; description: string; calendarIds: string[]; status: "active" | "inactive" };

/**
 * Booking menus (docs/CALENDARS.md "Booking menus"): one page that lists several calendars, each opening its own
 * booking page. Everyone with Calendars sees them; those who manage the account change them.
 */
export function BookingMenus({ subAccountId, menus, calendars, origin, manager }: { subAccountId: string; menus: Menu[]; calendars: Cal[]; origin: string; manager: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState<Draft | null>(null);
  const name = new Map(calendars.map((c) => [c.id, c.name]));

  const save = () =>
    start(async () => {
      if (!draft) return;
      const res = await saveBookingMenuAction(subAccountId, draft.id, { name: draft.name, description: draft.description, calendarIds: draft.calendarIds, status: draft.status });
      if (!res.ok) return void toast.error(res.error);
      toast.success(draft.id ? "Booking menu saved." : "Booking menu created.");
      setDraft(null);
      router.refresh();
    });
  const remove = (id: string) =>
    start(async () => {
      const res = await deleteBookingMenuAction(subAccountId, id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Booking menu deleted.");
      router.refresh();
    });
  const toggle = (id: string, on: boolean) => draft && setDraft({ ...draft, calendarIds: on ? [...draft.calendarIds, id] : draft.calendarIds.filter((x) => x !== id) });
  const move = (i: number, by: -1 | 1) => {
    if (!draft) return;
    const ids = [...draft.calendarIds];
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setDraft({ ...draft, calendarIds: ids });
  };

  return (
    <Card className="mt-6">
      <CardHeader
        title="Booking menus"
        description="One link that lists several calendars, for example all your services. Visitors pick one and book on its page."
        actions={
          manager ? (
            <Button size="sm" variant="secondary" onClick={() => setDraft({ id: null, name: "", description: "", calendarIds: calendars.filter((c) => c.status === "active").map((c) => c.id).slice(0, 20), status: "active" })}>
              New booking menu
            </Button>
          ) : null
        }
      />
      <div className="space-y-3 p-5">
        {menus.length === 0 ? <p className="text-sm text-muted">No booking menus yet.</p> : null}
        {menus.map((m) => (
          <div key={m.id} className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium text-ink">{m.name}</p>
                <p className="text-xs text-muted">{m.calendarIds.map((id) => name.get(id)).filter(Boolean).join(" · ") || "No calendars"}</p>
              </div>
              <div className="flex items-center gap-2">
                {m.status === "active" ? <Badge tone="success">Live</Badge> : <Badge>Off</Badge>}
                <a href={`/book/menu/${m.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-brand hover:underline">
                  Open <ExternalLink className="size-3.5" />
                </a>
                {manager ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setDraft({ id: m.id, name: m.name, description: m.description ?? "", calendarIds: m.calendarIds.filter((id) => name.has(id)), status: m.status })}>
                      Edit
                    </Button>
                    <ConfirmButton title={`Delete "${m.name}"?`} description="Its link stops working. The calendars stay." confirmLabel="Delete menu" onConfirm={() => remove(m.id)} disabled={pending}>
                      Delete
                    </ConfirmButton>
                  </>
                ) : null}
              </div>
            </div>
            <CopyLink url={`${origin}/book/menu/${m.id}`} label={`Link to ${m.name}`} qrName={m.name} />
          </div>
        ))}
      </div>
      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)} title={draft?.id ? "Edit booking menu" : "New booking menu"} wide>
        {draft ? (
          <div className="space-y-4">
            <div>
              <Label htmlFor="menu-name">Name</Label>
              <Input id="menu-name" value={draft.name} maxLength={120} placeholder="e.g. Book a session" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="menu-description" hint="Optional, shown under the name.">
                Description
              </Label>
              <Textarea id="menu-description" rows={3} maxLength={2000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-ink">Calendars on the menu</legend>
              <div className="grid gap-1 sm:grid-cols-2">
                {calendars.map((c) => (
                  <Checkbox key={c.id} label={c.status === "active" ? c.name : `${c.name} (paused, hidden until it's open)`} checked={draft.calendarIds.includes(c.id)} onChange={(e) => toggle(c.id, e.currentTarget.checked)} />
                ))}
              </div>
            </fieldset>
            {draft.calendarIds.length > 1 ? (
              <div>
                <p className="mb-2 text-sm font-medium text-ink">Order</p>
                <ol className="space-y-1">
                  {draft.calendarIds.map((id, i) => (
                    <li key={id} className="flex items-center justify-between rounded-md border border-line px-3 py-1.5 text-sm">
                      <span>
                        {i + 1}. {name.get(id)}
                      </span>
                      <span className="flex gap-1">
                        <Button size="sm" variant="ghost" aria-label={`Move ${name.get(id)} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                          <ArrowUp className="size-4" />
                        </Button>
                        <Button size="sm" variant="ghost" aria-label={`Move ${name.get(id)} down`} disabled={i === draft.calendarIds.length - 1} onClick={() => move(i, 1)}>
                          <ArrowDown className="size-4" />
                        </Button>
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
            <Checkbox label="Live (the link works)" checked={draft.status === "active"} onChange={(e) => setDraft({ ...draft, status: e.currentTarget.checked ? "active" : "inactive" })} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDraft(null)} disabled={pending}>
                Cancel
              </Button>
              <Button onClick={save} disabled={pending || !draft.name.trim()}>
                {draft.id ? "Save" : "Create menu"}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </Card>
  );
}
