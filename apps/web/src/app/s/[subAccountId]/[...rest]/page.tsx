import { notFound } from "next/navigation";
import { requireSubAccount } from "@/lib/session";

/**
 * Any address under an account that isn't one of its pages (a typo, an old or made-up link such as
 * /dashboard/contacts). Without this Next.js shows its own 404 before the account is looked at, so a client of an
 * account locked until onboarding is complete would see "not found" instead of being sent to Onboarding with the note
 * (docs/ONBOARDING-REVAMP.md "Onboarding lock"). requireSubAccount sends them there; anyone else gets the 404.
 */
export default async function UnknownAccountPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireSubAccount(subAccountId);
  notFound();
}
