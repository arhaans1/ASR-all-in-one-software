import { getAgencyUsage, PLAN_KEYS, PLANS, planOf } from "@asr/core";
import { Check } from "lucide-react";
import { UsageMeter } from "@/components/usage-meter";
import { Badge, Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Plan & usage" };

const fmt = (n: number | null, unit: string) => (n === null ? `Unlimited ${unit}` : `${n.toLocaleString("en-IN")} ${unit}`);

export default async function UsagePage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  await requireAgency(agencyId);
  const usage = await asUser((tx) => getAgencyUsage(tx, agencyId));
  const plan = planOf(usage.plan);
  const month = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(usage.periodStart);
  const m = (k: keyof typeof usage.metered) => usage.metered[k] ?? 0;

  return (
    <>
      <PageHeader
        title="Plan & usage"
        description="What your plan includes and how much of it you're using."
        actions={<Badge tone="brand">{plan.label} plan</Badge>}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Account limits" description="Across the agency and all client accounts." />
          <CardBody className="space-y-5">
            <UsageMeter label="Client accounts" used={usage.counts.subAccounts} limit={plan.subAccounts} />
            <UsageMeter
              label="Team members"
              used={usage.counts.seats + usage.counts.pendingInvites}
              limit={plan.seats}
              hint={usage.counts.pendingInvites ? `Includes ${usage.counts.pendingInvites} pending invitation(s).` : undefined}
            />
            <UsageMeter label="Contacts" used={usage.counts.contacts} limit={plan.contacts} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={`Messages & AI · ${month}`} description="Resets on the 1st of each month." />
          <CardBody className="space-y-5">
            <UsageMeter label="Emails" used={m("email")} limit={plan.email} />
            <UsageMeter label="SMS" used={m("sms")} limit={plan.sms} />
            <UsageMeter label="WhatsApp" used={m("whatsapp")} limit={plan.whatsapp} />
            <UsageMeter
              label="AI requests"
              used={m("ai_requests")}
              limit={plan.ai_requests}
              hint={m("ai_tokens") ? `${m("ai_tokens").toLocaleString("en-IN")} tokens on your own AI keys.` : undefined}
            />
          </CardBody>
        </Card>
      </div>

      <h2 className="mt-10 mb-4 text-base font-semibold text-ink">Plans</h2>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PLAN_KEYS.map((key) => {
          const p = PLANS[key];
          const current = key === usage.plan;
          return (
            <Card key={key} className={cn("p-5", current && "ring-2 ring-brand")}>
              <div className="mb-3 flex items-center justify-between">
                <p className="font-semibold text-ink">{p.label}</p>
                {current ? <Badge tone="brand">Current</Badge> : null}
              </div>
              <ul className="space-y-1.5 text-sm text-muted">
                {[
                  fmt(p.subAccounts, p.subAccounts === 1 ? "client account" : "client accounts"),
                  fmt(p.seats, "team members"),
                  fmt(p.contacts, "contacts"),
                  `${fmt(p.email, "emails")} / month`,
                  `${fmt(p.ai_requests, "AI requests")} / month`,
                ].map((line) => (
                  <li key={line} className="flex gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-brand" />
                    {line}
                  </li>
                ))}
              </ul>
            </Card>
          );
        })}
      </div>
      <p className="mt-4 text-sm text-muted">To change plans, contact your platform admin.</p>
    </>
  );
}
