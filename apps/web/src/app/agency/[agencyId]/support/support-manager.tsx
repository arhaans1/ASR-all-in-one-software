"use client";

import { LifeBuoy, ShieldOff, TimerReset } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { extendSupportGrantAction, grantSupportAction, revokeSupportGrantAction } from "@/app/support-actions";
import { Badge, Button, Card, EmptyState, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Grant = { id: string; platform_user_name: string | null; sub_account_name: string | null; reason: string | null; granted_by_name: string | null; expires_at: string; created_at: string; kind: "grant" | "owner_visit"; status: "active" | "expired" | "revoked" };
const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium", timeStyle: "short" });
const TONE = { active: "success", expired: "neutral", revoked: "danger" } as const;

export function SupportManager({ agencyId, grants, staff, accounts, durations }: { agencyId: string; grants: Grant[]; staff: { id: string; name: string; role: string }[]; accounts: { id: string; name: string }[]; durations: { hours: number; label: string }[] }) {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState(staff[0]?.id ?? "");
  const [scope, setScope] = useState("");
  const [hours, setHours] = useState(durations[1]?.hours ?? 24);
  const [reason, setReason] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>, done: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      toast.success(done);
      router.refresh();
    });

  const give = (
    <Button onClick={() => setOpen(true)} disabled={!staff.length}>
      <LifeBuoy /> Give access
    </Button>
  );

  return (
    <>
      <div className="mb-4 flex justify-end">{give}</div>
      {grants.length === 0 ? (
        <EmptyState icon={LifeBuoy} title="No support access given" action={give}>
          When you ask ASR for help with something in your account, give the person helping you access here.
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {grants.map((g) => (
              <li key={g.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3">
                <div className="text-sm">
                  <p className="font-medium text-ink">
                    {g.platform_user_name} · {g.sub_account_name ?? "the whole agency"} <Badge tone={TONE[g.status]}>{g.status}</Badge>{" "}
                    {g.kind === "owner_visit" ? <Badge tone="neutral" className="ml-1">Platform owner visit</Badge> : null}
                  </p>
                  <p className="text-xs text-muted">
                    {g.status === "active" ? `Until ${TIME.format(new Date(g.expires_at))}` : g.status === "expired" ? `Ended ${TIME.format(new Date(g.expires_at))}` : g.kind === "owner_visit" ? "Ended early" : "Revoked"}
                    {g.kind === "owner_visit" ? ` · opened ${TIME.format(new Date(g.created_at))}` : g.granted_by_name ? ` · given by ${g.granted_by_name}` : ""}
                    {g.reason && g.kind !== "owner_visit" ? ` · ${g.reason}` : ""}
                  </p>
                </div>
                {g.status !== "revoked" && g.kind !== "owner_visit" ? (
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => extendSupportGrantAction(agencyId, g.id, 24), "Extended by a day.")}>
                      <TimerReset /> {g.status === "active" ? "Extend a day" : "Restore for a day"}
                    </Button>
                    {g.status === "active" ? (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => revokeSupportGrantAction(agencyId, g.id), "Access revoked.")}>
                        <ShieldOff /> Revoke
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Dialog open={open} onOpenChange={setOpen} title="Give support access" description="They can see and change what an agency admin could, only where you allow and only until it ends.">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = await grantSupportAction(agencyId, { platformUserId: who, subAccountId: scope, hours, reason });
              if (!res.ok) return void toast.error(res.error);
              toast.success("Access given.");
              setOpen(false);
              setReason("");
              router.refresh();
            });
          }}
        >
          <div>
            <Label htmlFor="sg-who">Who</Label>
            <Select id="sg-who" value={who} onChange={(e) => setWho(e.target.value)}>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.role === "owner" ? "platform owner" : s.role})
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="sg-scope">Where</Label>
            <Select id="sg-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="">The whole agency</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  Only {a.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="sg-hours">For</Label>
            <Select id="sg-hours" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
              {durations.map((d) => (
                <option key={d.hours} value={d.hours}>
                  {d.label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="sg-reason" hint="optional">
              Reason
            </Label>
            <Input id="sg-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Fixing the webinar automation" />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || !who}>
              Give access
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
