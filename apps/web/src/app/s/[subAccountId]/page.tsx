import { visibleModules } from "@asr/core";
import { redirect } from "next/navigation";
import { EmptyState } from "@/components/ui";
import { requireSubAccount } from "@/lib/session";

/** Opens the Dashboard (docs/REPORTING.md "Dashboard"), or says why there's nothing to open. */
export default async function SubAccountHome({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (visibleModules(ctx.level, ctx.modules).length) redirect(`/s/${subAccountId}/dashboard`);
  return <EmptyState title="Nothing here yet">Ask your account admin to give you access to a module.</EmptyState>;
}
