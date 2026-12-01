import { canManage, contactDisplayName, getBoard, getPreferences, listContacts, listCustomFields, listPipelineSummaries, parseDealCard, visibleModules, type DealStatus } from "@asr/core";
import { KanbanSquare, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { ButtonLink, cn, EmptyState, formatMoney, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { Board } from "./board";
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
  searchParams: Promise<{ pipeline?: string; status?: string }>;
}) {
  const { subAccountId } = await params;
  const { pipeline: pipelineParam, status: statusParam } = await searchParams;
  const ctx = await requireModule(subAccountId, "opportunities");
  const manager = canManage(ctx.level);
  const visible = visibleModules(ctx.level, ctx.modules);
  const canReadContacts = visible.some((m) => m.key === "contacts");
  const canConverse = visible.some((m) => m.key === "conversations");
  const status = (STATUSES.find((s) => s.key === statusParam)?.key ?? "open") as DealStatus;

  const data = await asUser(async (tx) => {
    const pipelines = await listPipelineSummaries(tx, subAccountId);
    const pipeline = pipelines.find((p) => p.id === pipelineParam) ?? pipelines[0];
    if (!pipeline) return null;
    const [board, openBoard] = await Promise.all([
      getBoard(tx, subAccountId, pipeline.id, status),
      status === "open" ? null : getBoard(tx, subAccountId, pipeline.id, "open"),
    ]);
    const contacts = canReadContacts ? (await listContacts(tx, subAccountId, { limit: 500 })).rows : [];
    const dealFields = await listCustomFields(tx, subAccountId, "opportunity");
    const prefs = await getPreferences(tx, ctx.userId);
    return { pipelines, pipeline, board, openBoard: openBoard ?? board, contacts, dealFields, cardFields: parseDealCard(prefs.dealCard, dealFields.map((f) => f.key)) };
  });

  if (!data) {
    return <EmptyState icon={KanbanSquare} title="No pipelines yet">An admin can create one.</EmptyState>;
  }
  const { pipelines, pipeline, board, openBoard, contacts, dealFields, cardFields } = data;
  const total = board.reduce((sum, s) => sum + s.total, 0);
  const count = board.reduce((n, s) => n + s.opportunities.length, 0);
  const contactOptions = contacts
    .map((c) => ({ id: c.id, name: contactDisplayName(c) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const statusHref = (s: DealStatus) => `?${new URLSearchParams({ pipeline: pipeline.id, ...(s !== "open" ? { status: s } : {}) })}`;

  return (
    <>
      <PageHeader
        title="Opportunities"
        description={
          <>
            {count} {status} {count === 1 ? "deal" : "deals"} · <span className="font-medium text-ink tabular-nums">{formatMoney(total, "INR")}</span>
          </>
        }
        actions={
          <>
            {manager ? (
              <ButtonLink href={`/s/${subAccountId}/contacts/fields?object=opportunity`} variant="ghost">
                <SlidersHorizontal /> Deal fields
              </ButtonLink>
            ) : null}
            <PipelineSwitcher subAccountId={subAccountId} pipelines={pipelines} currentId={pipeline.id} status={status} canManage={manager} />
            {manager ? (
              <PipelineEditor
                subAccountId={subAccountId}
                pipeline={pipeline}
                canDelete={pipelines.length > 1}
                stages={openBoard.map((s) => ({ id: s.id, name: s.name, deals: s.opportunities.length }))}
              />
            ) : null}
          </>
        }
      />

      <Board
        subAccountId={subAccountId}
        pipelineId={pipeline.id}
        stages={board}
        contacts={contactOptions}
        dealFields={dealFields}
        cardFields={cardFields}
        access={{ conversations: canConverse, contacts: canReadContacts }}
        toolbar={
          <>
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
          <p className="hidden text-xs text-muted sm:block">Drag cards between stages. Click a card to edit it.</p>
        )}
          </>
        }
      />
    </>
  );
}
