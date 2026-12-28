import "server-only";
import { CLIENT_ASSETS_KEY, canImportFromDrive, countUnfiled, getIntakeOverview, libraryResponsesFolder, oneByOne, libraryView, libraryViewKey, listLibraryFilesPage, listLibraryFolders, listLibraryNatives, type LibrarySearch, storageStatus, type LibraryView, unreadOnboardingAlertIds } from "@asr/core";
import type { UserTx } from "@asr/db";
import { IntentLink as Link } from "@/components/intent-link";
import { OnboardingAlertsSeen } from "@/components/onboarding-alerts-seen";
import { IntakeAnswerSections } from "@/components/projects/intake-overview";
import { Card, CardBody } from "@/components/ui";
import { dashboardTabs } from "@/lib/dashboard-tabs";
import { libraryDocAccess } from "@/lib/docs";
import { asUser, type SubAccountContext } from "@/lib/session";
import { LibraryBrowser } from "./library-browser";

export type { LibrarySearch };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

/**
 * The Library for one client account (docs/ONBOARDING-REVAMP.md §4), loaded as the signed-in person (RLS applies). The
 * Library page (/media) renders this. No folder asked for: the first tab, or "02 Client Assets" for a client held on
 * onboarding, who only adds files here (docs and sheets wait: their editors are locked).
 */
export async function LibraryPage({ ctx, base, search }: { ctx: SubAccountContext; base: string; search: LibrarySearch }) {
  const sub = ctx.subAccount.id;
  const agency = AGENCY_LEVELS.includes(ctx.level);
  const answers = dashboardTabs(ctx).includes("onboarding");
  const held = ctx.onboardingLocked;
  const startKey = held ? CLIENT_ASSETS_KEY : null;
  const docs = held ? null : libraryDocAccess(ctx);
  // One transaction (each costs round trips to the database). The files of the folder the address names load with the
  // folders; only an address without one (the first tab) or naming a folder that's gone needs another read.
  const guess: LibraryView | null = search.archived === "1" ? { kind: "archived" } : search.f === "unfiled" ? { kind: "unfiled" } : search.f && UUID.test(search.f) ? { kind: "folder", id: search.f } : null;
  // The folder's docs and sheets come with its first page of files (docs/SHEETS.md "In the Library").
  const filesOf = async (tx: UserTx, v: LibraryView) => {
    if (v.kind === "responses") return null;
    const where = { folderId: v.kind === "folder" ? v.id : null, archived: v.kind === "archived" };
    const page = await listLibraryFilesPage(tx, sub, where);
    return docs ? { ...page, natives: await listLibraryNatives(tx, sub, where) } : page;
  };
  const { folders, unfiled, responsesTabId, view, page, intake, unread, storage, drive } = await asUser(async (tx, user) => {
    // One by one: statements of one transaction share a connection, and sent together they're slower behind the
    // pooler (packages/core/src/one-by-one.ts).
    const [folders, unfiled, responsesTabId, guessed, storage, drive] = await oneByOne(
      () => listLibraryFolders(tx, sub),
      () => countUnfiled(tx, sub),
      () => (answers ? libraryResponsesFolder(tx, sub) : null),
      () => (guess && search.responses !== "1" ? filesOf(tx, guess) : null),
      () => storageStatus(tx, sub),
      // The team's own Google accounts only, and never someone else's connection while logged in as them.
      () => (user.imp ? false : canImportFromDrive(tx, { userId: user.sub, agencyId: ctx.agency.id, agencyTeam: ctx.agencyTeam, email: user.email })),
    );
    const view = libraryView(search, folders, { agency, responsesTabId, startKey });
    const page = guess && guessed && libraryViewKey(guess) === libraryViewKey(view) ? guessed : await filesOf(tx, view);
    const intake = view.kind === "responses" ? await getIntakeOverview(tx, sub) : null;
    // Opening the responses clears the person's onboarding alerts (never while logged in as them).
    const unread = intake && !user.imp ? await unreadOnboardingAlertIds(tx, sub, user.sub) : [];
    return { folders, unfiled, responsesTabId, view, page, intake, unread, storage, drive };
  });

  let responses = null;
  if (intake) {
    responses = (
      <div className="max-w-4xl space-y-6">
        <OnboardingAlertsSeen subAccountId={sub} ids={unread} />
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
    <LibraryBrowser subAccountId={sub} base={base} folders={folders} view={view} page={page ?? { files: [], next: null }} unfiled={unfiled} agency={agency} docs={docs} responsesTabId={responsesTabId} storage={storage} drive={drive} held={held}>
      {responses}
    </LibraryBrowser>
  );
}
