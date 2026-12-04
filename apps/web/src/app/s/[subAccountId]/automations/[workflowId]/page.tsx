import { canManage, getWorkflow, listAccountPeople, listCustomFields, listTriggerLinks, listCalendars, listChannels, listTemplates, templateChoice, listCommunities, listWebinars, listCourses, listForms, listPipelineSummaries, listProducts, listStages, listMetaDatasets, listSocialAccounts, listSocialPostChoices, workflowFunnelDataset, workflowProgress } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";
import { WorkflowBuilder } from "./workflow-builder";

export const metadata = { title: "Workflow" };

export default async function WorkflowPage({ params }: { params: Promise<{ subAccountId: string; workflowId: string }> }) {
  const { subAccountId, workflowId } = await params;
  const ctx = await requireModule(subAccountId, "automations");
  if (!/^[0-9a-f-]{36}$/i.test(workflowId)) notFound();
  const data = await asUser(async (tx) => {
    const wf = await getWorkflow(tx, subAccountId, workflowId);
    if (!wf) return null;
    const pipelines = await listPipelineSummaries(tx, subAccountId).catch(() => []);
    const fields = await listCustomFields(tx, subAccountId).catch(() => []);
    return {
      wf,
      progress: await workflowProgress(tx, workflowId),
      forms: await listForms(tx, subAccountId).catch(() => []),
      calendars: await listCalendars(tx, subAccountId).catch(() => []),
      products: await listProducts(tx, subAccountId).catch(() => []),
      courses: await listCourses(tx, subAccountId).catch(() => []),
      communities: await listCommunities(tx, subAccountId).catch(() => []),
      webinars: await listWebinars(tx, subAccountId).catch(() => []),
      channels: await listChannels(tx, subAccountId).catch(() => []),
      templates: (await listTemplates(tx, subAccountId, { approvedOnly: true }).catch(() => [])).map(templateChoice),
      links: await listTriggerLinks(tx, subAccountId).catch(() => []),
      dateFields: fields.filter((f) => f.type === "date"),
      contactFields: fields.filter((f) => !f.readOnly),
      people: await listAccountPeople(tx, ctx.agency.id, subAccountId).catch(() => []),
      datasets: await listMetaDatasets(tx, subAccountId).catch(() => []),
      funnel: await workflowFunnelDataset(tx, subAccountId, workflowId),
      socialAccounts: await listSocialAccounts(tx, subAccountId).catch(() => []),
      socialPosts: await listSocialPostChoices(tx, subAccountId).catch(() => []),
      pipelines: await Promise.all(pipelines.map(async (p) => ({ id: p.id, name: p.name, stages: await listStages(tx, subAccountId, p.id) }))),
    };
  });
  if (!data) notFound();
  return (
    <>
      <Link href={`/s/${subAccountId}/automations`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Automations
      </Link>
      <WorkflowBuilder
        key={JSON.stringify([data.wf.status, data.wf.steps.length])}
        subAccountId={subAccountId}
        workflow={data.wf}
        canEdit={canManage(ctx.level)}
        progress={{ ...data.progress, recent: data.progress.recent.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) }}
        options={{
          subAccountId,
          templates: data.templates,
          forms: data.forms.map((f) => ({ id: f.id, name: f.name })),
          calendars: data.calendars.map((c) => ({ id: c.id, name: c.name })),
          products: data.products.map((p) => ({ id: p.id, name: p.name })),
          courses: data.courses.map((c) => ({ id: c.id, name: c.title })),
          communities: data.communities.map((c) => ({ id: c.id, name: c.name })),
          webinars: data.webinars.map((w) => ({ id: w.id, name: w.title })),
          links: data.links.map((l) => ({ id: l.id, name: `${l.name} ({{trigger_link.${l.slug}}})` })),
          dateFields: data.dateFields.map((f) => ({ id: f.key, name: f.label })),
          contactFields: data.contactFields.map((f) => ({ id: f.key, name: f.label, type: f.type, options: f.options })),
          people: data.people.map((p) => ({ id: p.userId, name: p.name })),
          whatsapp: [...new Set(data.channels.flatMap((c) => (c.kind === "whatsapp_qr" ? ["qr" as const] : c.kind === "whatsapp" ? ["api" as const] : [])))],
          qrNumbers: data.channels
            .filter((c) => c.kind === "whatsapp_qr")
            .map((c) => ({ id: c.id, name: [data.people.find((p) => p.userId === c.ownerUserId)?.name ?? (c.ownerUserId ? "Team member" : "Shared line"), /\d/.test(c.address) ? c.address : null].filter(Boolean).join(" · ") })),
          pipelines: data.pipelines.map((p) => ({ id: p.id, name: p.name, stages: p.stages.map((s) => ({ id: s.id, name: s.name })) })),
          datasets: data.datasets.map((d) => ({ id: d.id, name: d.name, test: Boolean(d.testEventCode), enabled: d.enabled, hasToken: d.hasToken })),
          funnel: data.funnel,
          socialAccounts: data.socialAccounts.map((a) => ({ id: a.id, name: a.username ? `${a.name} (@${a.username})` : a.name, platform: a.platform })),
          socialPosts: data.socialPosts,
        }}
      />
    </>
  );
}
