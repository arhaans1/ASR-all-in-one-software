import "server-only";
import { childFolders, countUnfiled, getIntakeOverview, libraryResponsesFolder, listLibraryFiles, listLibraryFolders } from "@asr/core";
import Link from "next/link";
import { IntakeAnswerSections } from "@/components/projects/intake-overview";
import { Card, CardBody } from "@/components/ui";
import { dashboardTabs } from "@/lib/dashboard-tabs";
import { asUser, type SubAccountContext } from "@/lib/session";
import { LibraryBrowser, type LibraryView } from "./library-browser";

export type LibrarySearch = { f?: string; archived?: string; responses?: string };

const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

/**
 * The Library for one client account (docs/ONBOARDING-REVAMP.md §4), loaded as the signed-in person (RLS applies). The
 * full page (/media) and the Dashboard's Library tab both render this. No folder asked for: the first tab.
 */
export async function LibraryPage({ ctx, base, search }: { ctx: SubAccountContext; base: string; search: LibrarySearch }) {
  const sub = ctx.subAccount.id;
  const agency = AGENCY_LEVELS.includes(ctx.level);
  const answers = dashboardTabs(ctx).includes("onboarding");
  // One transaction for the folders and the files shown (the files depend on which folder is open).
  const { folders, unfiled, responsesTabId, view, files } = await asUser(async (tx) => {
    const [folders, unfiled, responsesTabId] = await Promise.all([listLibraryFolders(tx, sub), countUnfiled(tx, sub), answers ? libraryResponsesFolder(tx, sub) : null]);
    const visibleTabs = childFolders(folders, null).filter((f) => agency || !f.hidden);
    let view: LibraryView;
    if (search.archived === "1") view = { kind: "archived" };
    else if (search.responses === "1" && responsesTabId) view = { kind: "responses" };
    else if (search.f === "unfiled") view = { kind: "unfiled" };
    else if (search.f && folders.some((f) => f.id === search.f)) view = { kind: "folder", id: search.f };
    else view = visibleTabs[0] ? { kind: "folder", id: visibleTabs[0].id } : { kind: "unfiled" };
    const files = view.kind === "responses" ? [] : await listLibraryFiles(tx, sub, { folderId: view.kind === "folder" ? view.id : null, archived: view.kind === "archived" });
    return { folders, unfiled, responsesTabId, view, files };
  });
  let responses = null;
  if (view.kind === "responses") {
    const intake = await asUser((tx) => getIntakeOverview(tx, sub));
    responses = (
      <div className="max-w-4xl space-y-6">
        <p className="text-sm text-muted">
          The answers from the onboarding form ({intake.completion}% complete). To change them,{" "}
          <Link href={`/s/${sub}/dashboard/onboarding`} className="font-medium text-brand hover:underline">
            open the onboarding form
          </Link>
          .
        </p>
        {intake.sections.some((s) => s.items.length) ? (
          <IntakeAnswerSections sections={intake.sections} />
        ) : (
          <Card>
            <CardBody className="text-sm text-muted">Nothing answered yet.</CardBody>
          </Card>
        )}
      </div>
    );
  }
  return (
    <LibraryBrowser key={JSON.stringify(view)} subAccountId={sub} base={base} folders={folders} view={view} files={files} unfiled={unfiled} agency={agency} responsesTabId={responsesTabId}>
      {responses}
    </LibraryBrowser>
  );
}
