import { searchKbArticles } from "@asr/core";
import { HelpCenter } from "@/components/help/help-center";
import { asUser, requireAgency, startLoading } from "@/lib/session";

export const metadata = { title: "Help" };

/** The help center for an agency's team (docs/SUPPORT.md): agency articles, and the client-account ones they also use. */
export default async function AgencyHelpPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { agencyId } = await params;
  const q = ((await searchParams).q ?? "").trim().slice(0, 200);
  const load = startLoading(asUser((tx) => searchKbArticles(tx, q, { audiences: ["agency", "account"], limit: 200 })));
  await requireAgency(agencyId);
  const base = `/agency/${agencyId}/help`;
  return <HelpCenter base={base} searchAction={base} query={q} results={await load()} audiences={["agency", "account"]} />;
}
