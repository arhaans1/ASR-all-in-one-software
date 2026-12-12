"use client";

import type { WhatsAppGroup } from "@asr/core";
import { AlertTriangle, RefreshCw, Search, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, cn, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { listWhatsAppGroupsAction, saveWhatsAppGroupsAction } from "../actions";

/**
 * "Groups" on a linked number's card (docs/CONVERSATIONS.md "WhatsApp groups"): Sync lists the groups the number is in;
 * ticked groups become contacts tagged "wa group" that conversations and automations can send to, from this number.
 */
export function WhatsAppGroupsButton({ subAccountId, channelId, numberName, limit }: { subAccountId: string; channelId: string; numberName: string; limit: number }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      wide
      title={`Groups on ${numberName}`}
      description="Tick the groups you want as contacts. You can then message them from Conversations and send them automations, from this number."
      trigger={
        <Button variant="ghost" size="sm">
          <Users /> Groups
        </Button>
      }
    >
      {open ? <GroupsPicker subAccountId={subAccountId} channelId={channelId} limit={limit} onDone={() => setOpen(false)} /> : null}
    </Dialog>
  );
}

function GroupsPicker({ subAccountId, channelId, limit, onDone }: { subAccountId: string; channelId: string; limit: number; onDone: () => void }) {
  const router = useRouter();
  const [groups, setGroups] = useState<WhatsAppGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [syncing, startSync] = useTransition();
  const [saving, startSave] = useTransition();

  const sync = () =>
    startSync(async () => {
      setError(null);
      const r = await listWhatsAppGroupsAction(subAccountId, channelId);
      if (!r.ok) return setError(r.error);
      setGroups(r.data);
      setPicked(new Set(r.data.filter((g) => g.on).map((g) => g.jid)));
    });
  // Sync once when the window opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(sync, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (groups ?? []).filter((g) => !q || g.name.toLowerCase().includes(q));
  }, [groups, query]);
  const changed = !!groups && (groups.some((g) => g.on !== picked.has(g.jid)));
  const full = picked.size >= limit;

  const toggle = (jid: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(jid)) next.delete(jid);
      else if (next.size < limit) next.add(jid);
      return next;
    });

  const save = () =>
    startSave(async () => {
      const picks = (groups ?? []).filter((g) => picked.has(g.jid)).map((g) => ({ jid: g.jid, name: g.name }));
      const r = await saveWhatsAppGroupsAction(subAccountId, channelId, picks);
      if (!r.ok) return void toast.error(r.error);
      toast.success(r.data.on ? `${r.data.on} group${r.data.on === 1 ? "" : "s"} on. Find them in Contacts under the "wa group" tag.` : "Groups turned off.");
      router.refresh();
      onDone();
    });

  return (
    <div className="space-y-4 text-sm">
      <div className="flex gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-ink">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
        <p>
          WhatsApp bans numbers that message groups too much. On a new number, wait 2 to 3 weeks before group messages and start with 5 to 10 a day. Message only groups that expect it and vary
          the wording. Messages to groups go out a few seconds apart.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search groups" aria-label="Search groups" className="pl-8" />
        </div>
        <Button variant="secondary" size="sm" onClick={sync} disabled={syncing}>
          <RefreshCw className={cn(syncing && "animate-spin")} /> {syncing ? "Syncing…" : "Sync"}
        </Button>
      </div>

      {error ? <p className="rounded-lg bg-danger/5 p-3 text-danger">{error}</p> : null}

      {groups === null && !error ? (
        <p className="py-8 text-center text-muted">Fetching this number&apos;s groups from WhatsApp…</p>
      ) : groups && !groups.length ? (
        <p className="py-8 text-center text-muted">This number isn&apos;t in any groups yet. Add it to a group on the phone, then Sync.</p>
      ) : groups ? (
        <ul className="max-h-[45vh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
          {shown.map((g) => {
            const on = picked.has(g.jid);
            return (
              <li key={g.jid}>
                <label className={cn("flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-muted/60", !on && full && "cursor-not-allowed opacity-60")}>
                  <input type="checkbox" className="size-4 accent-brand" checked={on} disabled={!on && full} onChange={() => toggle(g.jid)} />
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-success/10 text-success">
                    <Users className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">{g.name}</span>
                    <span className="block text-xs text-muted">
                      {g.size} member{g.size === 1 ? "" : "s"}
                      {g.onOtherNumber ? " · on for another number (ticking moves it here)" : ""}
                    </span>
                  </span>
                  {g.on ? <Badge tone="success">On</Badge> : null}
                </label>
              </li>
            );
          })}
          {!shown.length ? <li className="px-3 py-6 text-center text-muted">No groups match.</li> : null}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <p className="text-xs text-muted">
          {picked.size} of {limit} on
        </p>
        <Button className="ml-auto" size="sm" onClick={save} disabled={!changed || saving || syncing}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}
