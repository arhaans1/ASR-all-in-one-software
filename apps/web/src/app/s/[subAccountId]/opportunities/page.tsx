import { canExportDeals, canManage, contactsWithDuplicateOpenDeals, contactDisplayName, dealLocation, defaultPipeline, pipelineCookie, contactPickList, dealProductOptions, getPreferences, listAccountPeople, listCustomFields, listLostReasons, listWorkflows, listPipelineSummaries, listTags, loadBoard, parseDealCard, visibleModules, type DealStatus, oneByOne, dateRangeValue, pickedDates, resolveDateFilter } from "@asr/core";
import { Download, KanbanSquare, List, SlidersHorizontal, Upload } from "lucide-react";
import { cookies } from "next/headers";
import { IntentLink as Link } from "@/components/intent-link";
import { ButtonLink, buttonClass, cn, EmptyState, PageHeader } from "@/components/ui";
import type { DateSearch } from "@/lib/report-dates";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { Board } from "./board";
import { BoardTotals, BoardTotalsProvider } from "./board-totals";
import { PipelineEditor, PipelineSwitcher } from "./pipeline-editor";

export const metadata = { title: "Opportunities" };

const STATUSES: { key: DealStatus; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "won", label: "Won" },
  { key: "lost", label: "Lost" },
  { key: "abandoned", label: "Abandoned" },
];

export default async function OpportunitiesPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ pipeline?: string; status?: string; view?: string; deal?: string } & DateSearch>;
}) {
  const { subAccountId } = await params;
  const { pipeline: askedPipeline, status: statusParam, view: viewParam, deal: dealParam, ...dateParams } = await searchParams;
  // Deals added in these dates (docs/CONTACTS.md "Deal filters"); the database works the days out in the account's time zone.
  const added = dateRangeValue(resolveDateFilter(dateParams, { tz: "Asia/Kolkata" }));
  const view = viewParam === "list" ? "list" : "board";
  // A link to one deal (`?deal=`, e.g. from a custom object record) opens its pipeline and status with the deal open.
  const dealAt = dealParam ? await asUser((tx) => dealLocation(tx, subAccountId, dealParam)).catch(() => null) : null;
  const pipelineParam = askedPipeline ?? dealAt?.pipelineId;
  // No pipeline in the address: the one this person last picked in the switcher (a cookie), else the first
  // pipeline with open deals (core defaultPipeline).
  const remembered = (await cookies()).get(pipelineCookie(subAccountId))?.value ?? null;
  const status = (STATUSES.find((s) => s.key === statusParam)?.key ?? dealAt?.status ?? "open") as DealStatus;
  // The board loads while the access check runs (RLS applies). The pipeline list and the board load side by side in
  // two transactions: the board guesses the pipeline (the one asked for, else the first) and loads again in the rare
  // case the list picks another (an id that isn't one of the account's pipelines).
  const listsLoad = startLoading(
    asUser((tx, user) =>
      oneByOne(
        () => listPipelineSummaries(tx, subAccountId),
        () => listCustomFields(tx, subAccountId, "opportunity"),
        () => getPreferences(tx, user.sub),
        () => canExportDeals(tx, subAccountId),
        () => listLostReasons(tx, subAccountId),
      ),
    ),
  );
  const guessLoad = startLoading(asUser((tx) => loadBoard(tx, subAccountId, pipelineParam ?? remembered, status, added)).catch(() => null));
  const boardData = startLoading(
    (async () => {
      const [[pipelines, dealFields, prefs, canExport, lostReasons], guess] = await Promise.all([listsLoad(), guessLoad()]);
      const pipeline = pipelines.find((p) => p.id === pipelineParam) ?? defaultPipeline(pipelines, remembered);
      if (!pipeline) return null;
      const loaded = guess?.pipelineId === pipeline.id ? guess : await asUser((tx) => loadBoard(tx, subAccountId, pipeline.id, status, added));
      if (!loaded) return null;
      const { board, openBoard } = loaded;
      return { pipelines, pipeline, board, openBoard, dealFields, canExport, lostReasons, cardFields: parseDealCard(prefs.dealCard, dealFields.map((f) => f.key)) };
    })(),
  );
  // The contact picker is checked row by row by RLS, so it loads in its own transaction alongside the board and the
  // access check; it is used only when the person can open Contacts. New deal's product picker (which fills in the
  // value) comes along: active products, none without Payments (RLS).
  const pickLoad = startLoading(
    asUser((tx) =>
      oneByOne(
        () => contactPickList(tx, subAccountId, 500),
        () => dealProductOptions(tx, subAccountId),
      ),
    ),
  );
  const ctx = await requireModule(subAccountId, "opportunities");
  const manager = canManage(ctx.level);
  const visible = visibleModules(ctx.level, ctx.modules);
  const canReadContacts = visible.some((m) => m.key === "contacts");
  const canConverse = visible.some((m) => m.key === "conversations");

  // The list view's bulk bar: the team for "Assign owner", the contact tags for "Tag contacts" and the active
  // automations for "Add to automation" (people who can edit automations).
  const canEnroll =
    (ctx.level === "platform_admin" || ctx.permissions.includes("automations.edit")) && visible.some((m) => m.key === "automations");
  const bulkLoad =
    view === "list"
      ? asUser((tx) =>
          oneByOne(
            () => listAccountPeople(tx, ctx.agency.id, subAccountId),
            () => (canReadContacts ? listTags(tx, subAccountId) : Promise.resolve([])),
            async () => (canEnroll ? (await listWorkflows(tx, subAccountId)).filter((w) => w.status === "active") : []),
          ),
        ).catch(() => null)
      : Promise.resolve(null);
  const [loaded, [picked, dealProducts], bulk] = await Promise.all([boardData(), pickLoad(), bulkLoad]);
  const pickList = canReadContacts ? picked : [];
  const data = loaded ? { ...loaded, contacts: pickList } : null;

  if (!data) {
    return <EmptyState icon={KanbanSquare} title="No pipelines yet">An admin can create one.</EmptyState>;
  }
  // Edit pipeline shows how many contacts have more than one open deal here, to tidy up by hand.
  const duplicateContacts = manager ? await asUser((tx) => contactsWithDuplicateOpenDeals(tx, subAccountId, data.pipeline.id)).catch(() => 0) : 0;
  const { pipelines, pipeline, board, openBoard, contacts, dealFields, cardFields, canExport, lostReasons } = data;
  const total = board.reduce((sum, s) => sum + s.total, 0);
  const count = board.reduce((n, s) => n + s.opportunities.length, 0);
  const contactOptions = contacts
    .map((c) => ({ id: c.id, name: contactDisplayName(c) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const href = (s: DealStatus, v: "board" | "list") =>
    `?${new URLSearchParams({ pipeline: pipeline.id, ...(s !== "open" ? { status: s } : {}), ...(v === "list" ? { view: "list" } : {}), ...added })}`;
  const statusHref = (s: DealStatus) => href(s, view);

  return (
    <BoardTotalsProvider>
      <PageHeader
        title="Opportunities"
        description={
<BoardTotals status={status} count={count} total={total} />
        }
        actions={
          <>
            {manager ? (
              <ButtonLink href={`/s/${subAccountId}/contacts/fields?object=opportunity`} variant="ghost">
                <SlidersHorizontal /> Deal fields
              </ButtonLink>
            ) : null}
            <ButtonLink href={`/s/${subAccountId}/opportunities/import?pipeline=${pipeline.id}`} variant="ghost">
              <Upload /> Import
            </ButtonLink>
            {canExport ? (
              <a
                href={`/s/${subAccountId}/opportunities/export?${new URLSearchParams({ pipeline: pipeline.id, status, ...added })}`}
                className={buttonClass("ghost")}
                title={`Download the ${STATUSES.find((s) => s.key === status)!.label.toLowerCase()} deals of ${pipeline.name} as a CSV file`}
                data-deal-export
              >
                <Download /> Export
              </a>
            ) : null}
            <PipelineSwitcher subAccountId={subAccountId} pipelines={pipelines} currentId={pipeline.id} status={status} view={view} dates={added} canManage={manager} rememberAs={pipelineCookie(subAccountId)} />
            {manager ? (
              <PipelineEditor
                subAccountId={subAccountId}
                pipeline={pipeline}
                duplicateContacts={duplicateContacts}
                canDelete={pipelines.length > 1}
                stages={openBoard.map((s) => ({ id: s.id, name: s.name, deals: s.opportunities.length }))}
              />
            ) : null}
          </>
        }
      />

      <Board
        openDealId={dealAt ? dealParam : undefined}
        subAccountId={subAccountId}
        pipelineId={pipeline.id}
        stages={board}
        contacts={contactOptions}
        dealFields={dealFields}
        cardFields={cardFields}
        timeZone={ctx.subAccount.timezone}
        view={view}
        status={status}
        added={pickedDates(resolveDateFilter(dateParams, { tz: ctx.subAccount.timezone || "Asia/Kolkata" }))}
        people={bulk?.[0].map((p) => ({ value: p.userId, label: p.name }))}
        knownTags={bulk?.[1].map((t) => t.tag)}
        workflows={bulk?.[2].map((w) => ({ value: w.id, label: w.name }))}
        lostReasons={lostReasons}
        products={dealProducts}
        allowDuplicates={pipeline.allowDuplicateDeals ?? false}
        access={{ conversations: canConverse, contacts: canReadContacts, payments: visible.some((m) => m.key === "payments") }}
        toolbar={
          <>
        <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" aria-label="View">
          {(
            [
              ["board", "Board", KanbanSquare],
              ["list", "List", List],
            ] as const
          ).map(([v, label, Icon]) => (
            <Link
              key={v}
              href={href(status, v)}
              aria-current={v === view ? "page" : undefined}
              className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1 transition", v === view ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}
            >
              <Icon className="size-4" /> {label}
            </Link>
          ))}
        </nav>
        <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" aria-label="Deal status">
          {STATUSES.map((s) => (
            <Link
              key={s.key}
              href={statusHref(s.key)}
              aria-current={s.key === status ? "page" : undefined}
              className={cn("rounded-md px-3 py-1 transition", s.key === status ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}
            >
              {s.label}
            </Link>
          ))}
        </nav>
        {contactOptions.length === 0 ? (
          <p className="text-sm text-muted">
            {canReadContacts ? (
              <>
                Add a{" "}
                <Link href={`/s/${subAccountId}/contacts`} className="font-medium text-brand hover:underline">
                  contact
                </Link>{" "}
                first; every deal belongs to one.
              </>
            ) : (
              "You need access to Contacts to add deals."
            )}
          </p>
        ) : (
          view === "board" ? <p className="hidden text-xs text-muted sm:block">Drag cards between stages. Click a card to edit it.</p> : null
        )}
          </>
        }
      />
    </BoardTotalsProvider>
  );
}
