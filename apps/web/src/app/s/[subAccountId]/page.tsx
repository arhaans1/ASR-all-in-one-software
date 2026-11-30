import { modulePath, visibleModules } from "@asr/core";
import { redirect } from "next/navigation";
import { EmptyState } from "@/components/ui";
import { requireSubAccount } from "@/lib/session";

export default async function SubAccountHome({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  const first = visibleModules(ctx.level, ctx.modules)[0];
  if (first) redirect(`/s/${subAccountId}/${modulePath(first.key)}`);
  return <EmptyState title="Nothing here yet">Ask your account admin to give you access to a module.</EmptyState>;
}
