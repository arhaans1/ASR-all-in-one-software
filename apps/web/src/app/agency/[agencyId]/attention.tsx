"use client";

import { AlertTriangle, ArrowUpCircle, Check } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { resolveOnboardingAction, resolveUpgradeRequestAction } from "@/app/permission-actions";
import { Button, Card } from "@/components/ui";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Flag = { id: string; status: string; source: string; sub_account_name?: string | null; owner_email: string | null; owner_name: string | null; note: string | null; created_at: string };
type Request = { id: string; sub_account_id: string; sub_account_name: string; feature_label: string; requested_by_name: string | null; created_at: string };
const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" });

/** Checkouts that didn't create an account (duplicate owner, plan full) and clients asking for locked features. */
export function NeedsAttention({ agencyId, flags, requests }: { agencyId: string; flags: Flag[]; requests: Request[] }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      router.refresh();
    });
  if (!flags.length && !requests.length) return null;
  return (
    <Card className="mb-6">
      <div className="border-b border-line px-5 py-3">
        <p className="text-sm font-semibold text-ink">Needs attention</p>
      </div>
      <ul className="divide-y divide-line">
        {flags.map((f) => (
          <li key={f.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3">
            <span className="flex gap-3">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
              <span className="text-sm">
                <span className="font-medium text-ink">
                  {f.status === "duplicate" ? "Paid, but not a new client" : f.sub_account_name ? `Paid, plan not added to ${f.sub_account_name}` : "Paid, account not created"}: {f.owner_name || f.owner_email || "unknown buyer"}
                </span>
                <span className="block text-muted">
                  {f.note} {f.owner_email ? `(${f.owner_email})` : ""} · {DATE.format(new Date(f.created_at))}
                </span>
              </span>
            </span>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => resolveOnboardingAction(agencyId, f.id))}>
              <Check /> Dismiss
            </Button>
          </li>
        ))}
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3">
            <span className="flex gap-3">
              <ArrowUpCircle className="mt-0.5 size-4 shrink-0 text-brand" />
              <span className="text-sm">
                <span className="font-medium text-ink">
                  {r.sub_account_name} asked for {r.feature_label}
                </span>
                <span className="block text-muted">
                  {r.requested_by_name ? `${r.requested_by_name} · ` : ""}
                  {DATE.format(new Date(r.created_at))} · change it in{" "}
                  <Link href={`/agency/${agencyId}/features`} className="text-brand hover:underline">
                    Plans &amp; features
                  </Link>
                </span>
              </span>
            </span>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => resolveUpgradeRequestAction(agencyId, r.id))}>
              <Check /> Done
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
