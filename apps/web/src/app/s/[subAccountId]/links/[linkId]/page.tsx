import { getMenuLinkForAccount, menuLinkUrl } from "@asr/core";
import { ExternalLink } from "lucide-react";
import { notFound } from "next/navigation";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Link" };

/** An agency's custom menu link shown inside the app (docs/HIERARCHY.md "Custom menu links"). */
export default async function MenuLinkPage({ params }: { params: Promise<{ subAccountId: string; linkId: string }> }) {
  const { subAccountId, linkId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!/^[0-9a-f-]{36}$/i.test(linkId)) notFound();
  const link = await asUser((tx) => getMenuLinkForAccount(tx, subAccountId, linkId));
  if (!link) notFound();
  const url = menuLinkUrl(link.url, ctx.subAccount);
  return (
    <div data-wide="" className="-mx-4 -my-6 flex h-[calc(100dvh-3.5rem-var(--bottom-tabs-room,0px))] flex-col sm:-mx-6 lg:-mx-8 lg:-my-8 lg:h-dvh">
      <div className="flex items-center justify-between gap-3 border-b border-line bg-surface px-4 py-2">
        <h1 className="min-w-0 truncate text-sm font-semibold text-ink">{link.label}</h1>
        <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs text-muted hover:text-ink">
          Open in a new tab <ExternalLink className="size-3.5" />
        </a>
      </div>
      <iframe
        src={url}
        title={link.label}
        data-menu-link=""
        className="min-h-0 w-full flex-1 border-0 bg-white"
        referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
      />
      <p className="border-t border-line bg-surface px-4 py-1.5 text-xs text-muted">Blank? Some sites don&apos;t allow being shown inside another app. Use &ldquo;Open in a new tab&rdquo;.</p>
    </div>
  );
}
