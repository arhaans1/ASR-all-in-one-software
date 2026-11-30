import { contactDisplayName, getBoard, listContacts, listPipelines } from "@asr/core";
import Link from "next/link";
import { ActionForm, AutoSubmitSelect, SubmitButton } from "@/components/action-form";
import { Card, EmptyState, Field, formatMoney, inputClass, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createOpportunityAction, updateOpportunityAction } from "./actions";

export default async function OpportunitiesPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ pipeline?: string }>;
}) {
  const { subAccountId } = await params;
  const { pipeline: pipelineParam } = await searchParams;
  await requireModule(subAccountId, "opportunities");

  const data = await asUser(async (tx) => {
    const pipelines = await listPipelines(tx, subAccountId);
    const pipeline = pipelines.find((p) => p.id === pipelineParam) ?? pipelines[0];
    if (!pipeline) return { pipelines, pipeline: null, board: [], contacts: [] };
    const board = await getBoard(tx, subAccountId, pipeline.id);
    // Contacts can't be read without the "contacts" module; the board still works without them.
    const contacts = await listContacts(tx, subAccountId, { limit: 200 }).then((r) => r.rows);
    return { pipelines, pipeline, board, contacts };
  });

  if (!data.pipeline) {
    return <EmptyState title="No pipelines yet">An account admin can create one.</EmptyState>;
  }
  const { pipelines, pipeline, board, contacts } = data;
  const openValue = board.reduce((sum, s) => sum + s.total, 0);

  return (
    <>
      <PageHeader
        title="Opportunities"
        subtitle={`${pipeline.name} · ${formatMoney(openValue, "INR")} open`}
        actions={
          pipelines.length > 1 ? (
            <div className="flex gap-2 text-sm">
              {pipelines.map((p) => (
                <Link
                  key={p.id}
                  href={`?pipeline=${p.id}`}
                  className={`rounded-md px-3 py-1.5 ${p.id === pipeline.id ? "bg-brand text-white" : "border border-line"}`}
                >
                  {p.name}
                </Link>
              ))}
            </div>
          ) : null
        }
      />

      <div className="mb-6 flex gap-4 overflow-x-auto pb-2">
        {board.map((stage) => (
          <section key={stage.id} className="w-72 shrink-0 rounded-lg bg-surface p-3 ring-1 ring-line">
            <header className="mb-3 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold">{stage.name}</h2>
              <span className="text-xs text-muted">
                {stage.opportunities.length} · {formatMoney(stage.total, "INR")}
              </span>
            </header>
            <div className="space-y-2">
              {stage.opportunities.map((o) => (
                <article key={o.id} className="rounded-md border border-line bg-canvas p-3 text-sm">
                  <p className="font-medium">{o.title}</p>
                  <p className="text-xs text-muted">
                    <Link href={`/s/${subAccountId}/contacts/${o.contactId}`} className="hover:underline">
                      {o.contactName}
                    </Link>{" "}
                    · {formatMoney(o.value, o.currency)}
                  </p>
                  <ActionForm action={updateOpportunityAction.bind(null, subAccountId, o.id)} className="mt-2">
                    <AutoSubmitSelect name="move" defaultValue="" aria-label="Move deal" className={`${inputClass} w-full py-1 text-xs`}>
                      <option value="" disabled>
                        Move to…
                      </option>
                      {board
                        .filter((s) => s.id !== stage.id)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      <option value="won">Mark won</option>
                      <option value="lost">Mark lost</option>
                    </AutoSubmitSelect>
                  </ActionForm>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>

      <Card className="max-w-xl">
        <h2 className="mb-4 font-semibold">Add opportunity</h2>
        {contacts.length === 0 ? (
          <p className="text-sm text-muted">Add a contact first; every deal belongs to a contact.</p>
        ) : (
          <ActionForm
            action={createOpportunityAction.bind(null, subAccountId)}
            className="space-y-3"
            resetOnSuccess
            successMessage="Opportunity added."
          >
            <input type="hidden" name="pipelineId" value={pipeline.id} />
            <Field label="Deal name" name="title" required placeholder="Website + ads package" />
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Contact</span>
              <select name="contactId" required className={`${inputClass} w-full`}>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {contactDisplayName(c)}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Stage</span>
                <select name="stageId" className={`${inputClass} w-full`}>
                  {board.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <Field label="Value (₹)" name="value" type="number" min={0} step="1" defaultValue={0} />
            </div>
            <SubmitButton>Add opportunity</SubmitButton>
          </ActionForm>
        )}
      </Card>
    </>
  );
}
