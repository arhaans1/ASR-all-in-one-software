import { searchKbArticles } from "@asr/core";
import { HelpCenter } from "@/components/help/help-center";
import { asUser, requireSubAccount, startLoading } from "@/lib/session";

export const metadata = { title: "Help" };

/** The help center inside a client account (docs/SUPPORT.md): the client-account articles. */
export default async function SubAccountHelpPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { subAccountId } = await params;
  const q = ((await searchParams).q ?? "").trim().slice(0, 200);
  const load = startLoading(asUser((tx) => searchKbArticles(tx, q, { audiences: ["account"], limit: 200 })));
  await requireSubAccount(subAccountId);
  const base = `/s/${subAccountId}/help`;
  return <HelpCenter base={base} searchAction={base} query={q} results={await load()} audiences={["account"]} />;
}
