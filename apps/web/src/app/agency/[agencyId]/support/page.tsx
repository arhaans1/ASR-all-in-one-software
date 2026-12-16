import { listPlatformStaff, listSubAccounts, listSupportGrants, SUPPORT_DURATIONS } from "@asr/core";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { SupportManager } from "./support-manager";

export const metadata = { title: "Support access" };

export default async function SupportAccessPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencySection(agencyId, "support_access");
  if (!ctx.permissions.includes("team.manage")) notFound();
  const { grants, staff, subs } = await asUser(async (tx) => ({
    grants: await listSupportGrants(tx, agencyId),
    staff: await listPlatformStaff(tx, agencyId),
    subs: await listSubAccounts(tx, agencyId),
  }));
  return (
    <>
      <PageHeader
        title="Support access"
        description="ASR's platform team can't see your agency's data unless you let them. Give one person access to the whole agency or one client account, for a set time. Revoking takes effect immediately. The platform owner can open any account to run the platform; each visit is listed here and in Activity."
      />
      <SupportManager
        agencyId={agencyId}
        grants={grants.map((g) => ({ ...g, expires_at: String(g.expires_at), created_at: String(g.created_at) }))}
        staff={staff.map((s) => ({ id: s.user_id, name: s.name, role: s.role }))}
        accounts={subs.map((s) => ({ id: s.id, name: s.name }))}
        durations={SUPPORT_DURATIONS.map((d) => ({ hours: d.hours, label: d.label }))}
      />
    </>
  );
}
