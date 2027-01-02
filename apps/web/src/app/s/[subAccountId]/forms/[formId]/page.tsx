import { aiLeadCheckStatus, getForm, idleFormAutomations, listCustomFields, leadCheckStatus, listAccountTeam, listAiCorrections, oneByOne } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { IdleAutomationsNotice } from "@/components/automations/idle-automations-notice";
import { audienceOrigin } from "@/lib/audience-origin";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { FormBuilder } from "./form-builder";

export const metadata = { title: "Edit form" };

export default async function FormBuilderPage({ params }: { params: Promise<{ subAccountId: string; formId: string }> }) {
  const { subAccountId, formId } = await params;
  const loaded = startLoading(
    asUser((tx) =>
      oneByOne(
        () => getForm(tx, subAccountId, formId),
        () => listCustomFields(tx, subAccountId, "contact").catch(() => []),
        () => listAccountTeam(tx, subAccountId).catch(() => []),
        // Automations this form starts that aren't on (its submissions would go nowhere).
        () => (/^[0-9a-f-]{36}$/i.test(formId) ? idleFormAutomations(tx, subAccountId, [formId]).catch(() => []) : Promise.resolve([])),
        () => leadCheckStatus(tx, subAccountId).catch(() => null),
        () => aiLeadCheckStatus(tx, subAccountId).catch(() => null),
        () => (/^[0-9a-f-]{36}$/i.test(formId) ? listAiCorrections(tx, subAccountId, formId).catch(() => []) : Promise.resolve([])),
      ),
    ),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(formId)) notFound();
  const [form, defs, team, idle, paidChecks, aiStatus, aiExamples] = await loaded();
  if (!form) notFound();
  return (
    <>
      <Link href={`/s/${subAccountId}/forms`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Forms
      </Link>
      {form.status === "active" ? <IdleAutomationsNotice subAccountId={subAccountId} automations={idle} /> : null}
      <FormBuilder
        key={form.updatedAt.toISOString()}
        subAccountId={subAccountId}
        form={form}
        customDefs={defs.filter((d) => !d.readOnly).map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options, placeholder: d.placeholder }))}
        shareUrl={`${await audienceOrigin(subAccountId)}/f/${form.id}`}
        embedOrigin={await requestOrigin()}
        brandColor={(ctx.agency.branding.primaryColor as string | undefined) ?? "#4f46e5"}
        team={team}
        paidChecks={paidChecks}
        aiStatus={aiStatus}
        aiExamples={aiExamples}
        agencyId={ctx.agency.id}
      />
    </>
  );
}
