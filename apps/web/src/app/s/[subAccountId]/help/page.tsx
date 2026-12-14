import { searchKbArticles, supportCanOpen } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { HelpCenter } from "@/components/help/help-center";
import { buttonClass } from "@/components/ui/button";
import { asUser, requireSubAccount, startLoading } from "@/lib/session";

export const metadata = { title: "Help" };

/** The help center inside a client account (docs/SUPPORT.md): the client-account articles, and the way to support. */
export default async function SubAccountHelpPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { subAccountId } = await params;
  const q = ((await searchParams).q ?? "").trim().slice(0, 200);
  const load = startLoading(asUser((tx) => searchKbArticles(tx, q, { audiences: ["account"], limit: 200 })));
  const ctx = await requireSubAccount(subAccountId);
  const canOpen = await asUser((tx) => supportCanOpen(tx, ctx.agency.id, subAccountId));
  const base = `/s/${subAccountId}/help`;
  return (
    <HelpCenter
      base={base}
      searchAction={base}
      query={q}
      results={await load()}
      audiences={["account"]}
      actions={
        <div className="flex flex-wrap gap-2">
          <Link href={`${base}/tickets`} className={buttonClass("secondary")}>
            Your tickets
          </Link>
          {canOpen ? (
            <Link href={`${base}/tickets/new`} className={buttonClass("primary")}>
              Contact support
            </Link>
          ) : null}
        </div>
      }
    />
  );
}
