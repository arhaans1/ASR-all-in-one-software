import { studentApps } from "@asr/core";
import { AppWindow } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { portalTx } from "@/lib/learn";
import { portalBase, portalHome } from "@/lib/portal-base";
import { AppCards } from "../_ui/apps/app-cards";
import { eCard, eMuted, ePrimary } from "../_ui/engagement/styles";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { PageTitle, PortalCanvas } from "../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Apps", robots: { index: false } };

/**
 * Apps (docs/COMMUNITY.md "Mini apps"): the community's published mini apps, locked ones with the tiers that open
 * them. Apps placed only in courses show on their courses; link-only apps open from the team's own links.
 */
export default async function Apps({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { contactId, home } = await requirePortal(sub, "/apps");
  const apps = await portalTx((tx) => studentApps(tx, sub, contactId, "community"));
  return (
    <PortalShell sub={sub} tab="apps" home={home}>
      <PortalCanvas width="max-w-4xl" className="space-y-5">
        <PageTitle title="Apps" sub="Tools from the team to help you keep going." />
        {apps.length ? (
          <AppCards base={base} apps={apps} />
        ) : (
          <div data-empty-state="apps" className={`${eCard} px-6 py-10 text-center`}>
            <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--primary-soft)]">
              <AppWindow className="size-6 text-[var(--primary-ink)]" aria-hidden="true" />
            </span>
            <p className="mt-4 text-lg font-semibold">No apps yet</p>
            <p className={`mx-auto mt-1 max-w-sm text-[15px] ${eMuted}`}>When the team adds one, it shows here.</p>
            <Link href={portalHome(base)} className={`${ePrimary} mt-5`}>
              Back to the feed
            </Link>
          </div>
        )}
      </PortalCanvas>
    </PortalShell>
  );
}
