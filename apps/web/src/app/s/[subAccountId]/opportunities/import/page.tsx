import { canImportContacts, listCustomFields, listPipelinesWithStages } from "@asr/core";
import { ArrowLeft, KanbanSquare } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { DealImportWizard } from "./import-wizard";

export const metadata = { title: "Import deals" };

export default async function ImportDealsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ pipeline?: string }>;
}) {
  const { subAccountId } = await params;
  const { pipeline: pipelineParam } = await searchParams;
  const ctx = await requireModule(subAccountId, "opportunities");
  const { pipelines, fields, addContacts } = await asUser(async (tx) => ({
    pipelines: await listPipelinesWithStages(tx, subAccountId),
    // Read-only (system) fields aren't imported.
    fields: (await listCustomFields(tx, subAccountId, "opportunity")).filter((f) => !f.readOnly).map((f) => ({ key: f.key, label: f.label })),
    addContacts: await canImportContacts(tx, subAccountId),
  }));
  const back = (
    <Link href={`/s/${subAccountId}/opportunities${pipelineParam ? `?pipeline=${encodeURIComponent(pipelineParam)}` : ""}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
      <ArrowLeft className="size-4" /> Opportunities
    </Link>
  );
  if (pipelines.length === 0) {
    return (
      <div className="max-w-3xl">
        {back}
        <EmptyState icon={KanbanSquare} title="No pipelines yet">An admin can create one first.</EmptyState>
      </div>
    );
  }
  const initial = pipelines.find((p) => p.id === pipelineParam) ?? pipelines[0]!;
  return (
    <div className="max-w-3xl">
      {back}
      <PageHeader title="Import deals" description={`Bring deals into ${ctx.subAccount.name}'s pipelines from a spreadsheet.`} />
      <DealImportWizard
        subAccountId={subAccountId}
        pipelines={pipelines.map((p) => ({ id: p.id, name: p.name, stages: p.stages.map((s) => s.name) }))}
        initialPipelineId={initial.id}
        customFields={fields}
        canAddContacts={addContacts}
      />
    </div>
  );
}
