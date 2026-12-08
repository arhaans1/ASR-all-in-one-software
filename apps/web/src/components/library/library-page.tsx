import "server-only";
import { countUnfiled, getIntakeOverview, libraryResponsesFolder, oneByOne, libraryView, libraryViewKey, listLibraryFilesPage, listLibraryFolders, type LibrarySearch, type LibraryView } from "@asr/core";
import type { UserTx } from "@asr/db";
import Link from "next/link";
import { IntakeAnswerSections } from "@/components/projects/intake-overview";
import { Card, CardBody } from "@/components/ui";
import { dashboardTabs } from "@/lib/dashboard-tabs";
import { asUser, type SubAccountContext } from "@/lib/session";
import { LibraryBrowser } from "./library-browser";

export type { LibrarySearch };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

/**
 * The Library for one client account (docs/ONBOARDING-REVAMP.md §4), loaded as the signed-in person (RLS applies). The
 * full page (/media) and the Dashboard's Library tab both render this. No folder asked for: the first tab.
 */
export async function LibraryPage({ ctx, base, search }: { ctx: SubAccountContext; base: string; search: LibrarySearch }) {
  const sub = ctx.subAccount.id;
  const agency = AGENCY_LEVELS.includes(ctx.level);
  const answers = dashboardTabs(ctx).includes("onboarding");
  // One transaction (each costs round trips to the database). The files of the folder the address names load with the
  // folders; only an address without one (the first tab) or naming a folder that's gone needs another read.
  const guess: LibraryView | null = search.archived === "1" ? { kind: "archived" } : search.f === "unfiled" ? { kind: "unfiled" } : search.f && UUID.test(search.f) ? { kind: "folder", id: search.f } : null;
  const filesOf = (tx: UserTx, v: LibraryView) =>
    v.kind === "responses" ? null : listLibraryFilesPage(tx, sub, { folderId: v.kind === "folder" ? v.id : null, archived: v.kind === "archived" });
  const { folders, unfiled, responsesTabId, view, page, intake } = await asUser(async (tx) => {
    // One by one: statements of one transaction share a connection, and sent together they're slower behind the
    // pooler (packages/core/src/one-by-one.ts).
    const [folders, unfiled, responsesTabId, guessed] = await oneByOne(
      () => listLibraryFolders(tx, sub),
      () => countUnfiled(tx, sub),
      () => (answers ? libraryResponsesFolder(tx, sub) : null),
      () => (guess && search.responses !== "1" ? filesOf(tx, guess) : null),
    );
    const view = libraryView(search, folders, { agency, responsesTabId });
    const page = guess && guessed && libraryViewKey(guess) === libraryViewKey(view) ? guessed : await filesOf(tx, view);
    const intake = view.kind === "responses" ? await getIntakeOverview(tx, sub) : null;
    return { folders, unfiled, responsesTabId, view, page, intake };
  });

  let responses = null;
  if (intake) {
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
    <LibraryBrowser subAccountId={sub} base={base} folders={folders} view={view} page={page ?? { files: [], next: null }} unfiled={unfiled} agency={agency} responsesTabId={responsesTabId}>
      {responses}
    </LibraryBrowser>
  );
}
