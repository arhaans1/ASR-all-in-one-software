import { searchKbArticles } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { HelpCenter } from "@/components/help/help-center";
import { buttonClass } from "@/components/ui/button";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";

export const metadata = { title: "Help" };

/** The help center for an agency's team (docs/SUPPORT.md): agency articles, the client-account ones, and support. */
export default async function AgencyHelpPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { agencyId } = await params;
  const q = ((await searchParams).q ?? "").trim().slice(0, 200);
  const load = startLoading(asUser((tx) => searchKbArticles(tx, q, { audiences: ["agency", "account"], limit: 200 })));
  await requireAgencySection(agencyId, "help");
  const base = `/agency/${agencyId}/help`;
  return (
    <HelpCenter
      base={base}
      searchAction={base}
      query={q}
      results={await load()}
      audiences={["agency", "account"]}
      actions={
        <div className="flex flex-wrap gap-2">
          <Link href={`${base}/tickets`} className={buttonClass("secondary")}>
            Support tickets
          </Link>
          <Link href={`${base}/tickets/new`} className={buttonClass("primary")}>
            Contact support
          </Link>
        </div>
      }
    />
  );
}
