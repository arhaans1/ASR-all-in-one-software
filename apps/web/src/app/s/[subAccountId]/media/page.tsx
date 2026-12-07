import { listMedia, MEDIA_FOLDER_LABELS, MEDIA_FOLDERS } from "@asr/core";
import { Images, Sparkles } from "lucide-react";
import Link from "next/link";
import { ButtonLink, PageHeader } from "@/components/ui";
import { asUser, requireMediaLibrary, startLoading } from "@/lib/session";
import { MediaLibrary } from "./media-library";

export const metadata = { title: "Media library" };

/** Images for this client account, in folders. Generated images land here too. */
export default async function MediaPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ folder?: string; archived?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const folder = (MEDIA_FOLDERS as readonly string[]).includes(sp.folder ?? "") ? sp.folder! : null;
  const archived = sp.archived === "1";
  // Started while the access check runs (RLS applies either way); only read once the check passed.
  const load = startLoading(asUser((tx) => listMedia(tx, subAccountId, { folder, archived, kind: "files" })));
  const ctx = await requireMediaLibrary(subAccountId);
  const items = await load();
  const studio = ctx.modules.includes("project_studio");
  const href = (f: string | null, a = false) => `/s/${subAccountId}/media${f || a ? "?" : ""}${f ? `folder=${f}` : ""}${f && a ? "&" : ""}${a ? "archived=1" : ""}`;
  return (
    <>
      <PageHeader
        title="Media library"
        description={`Images for ${ctx.subAccount.name}. Use them in pages and funnels; generated mockups, banners and ads are saved here.`}
        actions={
          studio ? (
            <ButtonLink href={`/s/${subAccountId}/project-studio`} variant="secondary" size="sm">
              <Sparkles /> Generate images
            </ButtonLink>
          ) : null
        }
      />
      <nav className="mb-4 flex flex-wrap gap-1 text-sm" aria-label="Folders">
        {[null, ...MEDIA_FOLDERS].map((f) => (
          <Link key={f ?? "all"} href={href(f, archived)} className={`rounded-md px-3 py-1.5 ${f === folder ? "bg-brand text-white" : "text-muted hover:bg-surface-muted"}`}>
            {f ? MEDIA_FOLDER_LABELS[f] : "All"}
          </Link>
        ))}
        <Link href={href(folder, !archived)} className="ml-auto flex items-center gap-1 rounded-md px-3 py-1.5 text-muted hover:bg-surface-muted">
          <Images className="size-4" /> {archived ? "Back to the library" : "Archived"}
        </Link>
      </nav>
      <MediaLibrary subAccountId={subAccountId} items={items} folder={folder} archived={archived} />
    </>
  );
}
