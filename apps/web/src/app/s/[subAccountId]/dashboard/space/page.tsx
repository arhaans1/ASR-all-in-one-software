import { getIntakeOverview, isSpaceFolder, listMedia, listMediaFolders, MEDIA_FOLDER_LABELS, SPACE_FOLDERS, type SpaceFolder } from "@asr/core";
import { ClipboardList, Images } from "lucide-react";
import Link from "next/link";
import { IntakeAnswerSections } from "@/components/projects/intake-overview";
import { SpaceBrowser } from "@/components/space/space-browser";
import { Card, CardBody } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { canOpenMedia, dashboardTabs, requireSpace } from "@/lib/dashboard-tabs";
import { asUser } from "@/lib/session";

export const metadata = { title: "Space" };

/**
 * Space (docs/ONBOARDING-REVAMP.md §4): the account's files, Google Drive style, on top of the media library. One tab
 * per folder (Logo & brand, Coach images, Testimonials, Case studies, Image ads, LMS banners, Product boxes), plus the
 * onboarding form's answers. Files from the onboarding form land in their folder here.
 */
export default async function SpaceTab({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ folder?: string; in?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireSpace(subAccountId);
  const team = canOpenMedia(ctx);
  const responses = dashboardTabs(ctx).includes("onboarding");
  const view: SpaceFolder | "responses" = sp.folder === "responses" && responses ? "responses" : isSpaceFolder(sp.folder ?? "") ? (sp.folder as SpaceFolder) : "brand";
  const base = `/s/${subAccountId}/dashboard/space`;

  const tabs = (
    <nav className="mb-4 flex flex-wrap items-center gap-1 text-sm" aria-label="Space folders">
      {SPACE_FOLDERS.map((f) => (
        <Link key={f} href={`${base}?folder=${f}`} aria-current={view === f ? "page" : undefined} className={cn("rounded-md px-3 py-1.5", view === f ? "bg-brand text-white" : "text-muted hover:bg-surface-muted")}>
          {MEDIA_FOLDER_LABELS[f]}
        </Link>
      ))}
      {responses ? (
        <Link href={`${base}?folder=responses`} aria-current={view === "responses" ? "page" : undefined} className={cn("inline-flex items-center gap-1 rounded-md px-3 py-1.5", view === "responses" ? "bg-brand text-white" : "text-muted hover:bg-surface-muted")}>
          <ClipboardList className="size-4" /> Onboarding responses
        </Link>
      ) : null}
      {team ? (
        <Link href={`/s/${subAccountId}/media`} className="ml-auto inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-muted hover:bg-surface-muted">
          <Images className="size-4" /> Full media library
        </Link>
      ) : null}
    </nav>
  );

  if (view === "responses") {
    const intake = await asUser((tx) => getIntakeOverview(tx, subAccountId));
    const answered = intake.sections.some((s) => s.items.length);
    return (
      <>
        {tabs}
        <div className="max-w-4xl space-y-6">
          <p className="text-sm text-muted">
            The answers from the onboarding form ({intake.completion}% complete). To change them,{" "}
            <Link href={`/s/${subAccountId}/dashboard/onboarding`} className="font-medium text-brand hover:underline">open the onboarding form</Link>.
          </p>
          {answered ? (
            <IntakeAnswerSections sections={intake.sections} />
          ) : (
            <Card>
              <CardBody className="text-sm text-muted">Nothing answered yet.</CardBody>
            </Card>
          )}
        </div>
      </>
    );
  }

  const folders = await asUser((tx) => listMediaFolders(tx, subAccountId, view));
  const currentId = folders.some((f) => f.id === sp.in) ? sp.in! : null;
  const items = await asUser((tx) => listMedia(tx, subAccountId, { folder: view, folderId: currentId, kind: "files" }));
  return (
    <>
      {tabs}
      <SpaceBrowser key={`${view}:${currentId ?? ""}`} subAccountId={subAccountId} folder={view} folders={folders} currentId={currentId} items={items} userId={ctx.userId} team={team} />
    </>
  );
}
