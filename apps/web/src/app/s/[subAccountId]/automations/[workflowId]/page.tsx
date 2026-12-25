import { calendarChoices, canManage, listEmailTemplates, workflowEmailChoices, communityChoices, courseChoices, formChoices, getWorkflow, listAccountPeople, listChannels, listBroadcasts, listCustomFields, listCustomObjects, listCustomValues, listLeadForms, listMetaDatasets, listSocialAccounts, listSocialPostChoices, socialLeadsEnabled, listTemplates, listTriggerLinks, pageChoices, pipelineChoices, productChoices, templateChoice, webinarChoices, workflowChoices, workflowFunnelDataset, workflowProgress, oneByOne, teamPhones, teamPhone } from "@asr/core";
import { ArrowLeft, Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { WorkflowBuilder } from "./workflow-builder";
import { automationAccess } from "@/lib/automation-access";

export const metadata = { title: "Workflow" };

export default async function WorkflowPage({ params, searchParams }: { params: Promise<{ subAccountId: string; workflowId: string }>; searchParams: Promise<{ ai?: string }> }) {
  const { subAccountId, workflowId } = await params;
  const { ai } = await searchParams;
  const validId = /^[0-9a-f-]{36}$/i.test(workflowId);
  // Everything loads while the access check runs (RLS applies), in two transactions side by side,
  // the pickers in one and the workflow in the other. The pickers only need ids and names (packages/core/src/choices.ts).
  const workflow = startLoading(
    validId
      ? asUser(async (tx) => {
          const wf = await getWorkflow(tx, subAccountId, workflowId);
          if (!wf) return null;
          const [progress, funnel, fields, links, templates, channels, datasets, socialAccounts, socialPosts, customValues, broadcastList, objects, leadForms] = await oneByOne(
            () => workflowProgress(tx, workflowId),
            () => workflowFunnelDataset(tx, subAccountId, workflowId),
            () => listCustomFields(tx, subAccountId).catch(() => []),
            () => listTriggerLinks(tx, subAccountId).catch(() => []),
            () => listTemplates(tx, subAccountId, { approvedOnly: true }).catch(() => []),
            () => listChannels(tx, subAccountId).catch(() => []),
            () => listMetaDatasets(tx, subAccountId).catch(() => []),
            () => listSocialAccounts(tx, subAccountId).catch(() => []),
            () => listSocialPostChoices(tx, subAccountId).catch(() => []),
            () => listCustomValues(tx, subAccountId).catch(() => []),
            () => listBroadcasts(tx, subAccountId).catch(() => []),
            // Needs Contacts too (RLS); without it the trigger's object list is empty.
            () => listCustomObjects(tx, subAccountId).catch(() => []),
            () => listLeadForms(tx, subAccountId).catch(() => []),
          );
          return { wf, progress, funnel, fields, links, templates: templates.map(templateChoice), channels, datasets, socialAccounts, socialPosts, customValues, broadcastList, objects, leadForms };
        })
      : Promise.resolve(null),
  );
  const pickers = startLoading(
    validId
      ? asUser((tx) =>
          oneByOne(
            () => formChoices(tx, subAccountId).catch(() => []),
            () => calendarChoices(tx, subAccountId).catch(() => []),
            () => productChoices(tx, subAccountId).catch(() => []),
            () => courseChoices(tx, subAccountId).catch(() => []),
            () => communityChoices(tx, subAccountId).catch(() => []),
            () => webinarChoices(tx, subAccountId).catch(() => []),
            () => pipelineChoices(tx, subAccountId).catch(() => []),
            () => workflowChoices(tx, subAccountId).catch(() => []),
            () => workflowEmailChoices(tx, subAccountId).catch(() => []),
            () => listEmailTemplates(tx, subAccountId).catch(() => []),
            () => pageChoices(tx, subAccountId).catch(() => []),
          ),
        )
      : Promise.resolve(null),
  );
  const ctx = await requireModule(subAccountId, "automations");
  if (!validId) notFound();
  const [main, lists, [people, phones]] = await Promise.all([workflow(), pickers(), asUser(async (tx) => [await listAccountPeople(tx, ctx.agency.id, subAccountId), await teamPhones(tx, ctx.agency.id, subAccountId)] as const).catch(() => [[], new Map()] as [Awaited<ReturnType<typeof listAccountPeople>>, Awaited<ReturnType<typeof teamPhones>>])]);
  const [forms, calendars, products, courses, communities, webinars, pipelines, otherWorkflows, workflowEmails, emailTemplates, sitePages] = lists ?? [[], [], [], [], [], [], [], [], [], [], []];
  const data = main
    ? {
        ...main,
        forms,
        calendars,
        products,
        courses,
        communities,
        webinars,
        sitePages,
        pipelines,
        otherWorkflows,
        workflowEmails,
        emailTemplates,
        people,
        dateFields: main.fields.filter((f) => f.type === "date"),
        contactFields: main.fields.filter((f) => !f.readOnly),
      }
    : null;
  if (!data) notFound();
  return (
    <>
      <Link href={`/s/${subAccountId}/automations`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Automations
      </Link>
      {ai !== undefined ? (
        <div role="status" className="mb-4 rounded-lg border border-accent/30 bg-accent/5 px-4 py-3 text-sm" data-ai-built>
          <p className="flex items-center gap-1.5 font-medium text-ink">
            <Sparkles className="size-4 text-accent" aria-hidden /> Built with AI as a draft
          </p>
          {ai ? <p className="mt-1 text-muted">{ai.slice(0, 400)}</p> : null}
          <p className="mt-1 text-muted">Check the trigger and every message (fill in anything in [square brackets]), then turn it on.</p>
        </div>
      ) : null}
      <WorkflowBuilder
        key={JSON.stringify([data.wf.status, data.wf.steps.length])}
        subAccountId={subAccountId}
        workflow={data.wf}
        canEdit={canManage(ctx.level)}
        canDelete={automationAccess(ctx).delete}
        timeZone={ctx.subAccount.timezone || "Asia/Kolkata"}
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
          objects: data.objects.map((o) => ({ id: o.id, name: o.name, primaryLabel: o.primaryLabel, fields: o.fields.map((f) => ({ id: f.key, name: f.label })) })),
          pages: data.sitePages.map((p) => ({ id: p.id, name: `${p.title || "Untitled"} (/${p.slug})` })),
          workflows: data.otherWorkflows.filter((w) => w.id !== workflowId).map((w) => ({ id: w.id, name: w.status === "active" ? w.name : `${w.name} (${w.status})` })),
          links: data.links.map((l) => ({ id: l.id, name: `${l.name} ({{trigger_link.${l.slug}}})` })),
          dateFields: data.dateFields.map((f) => ({ id: f.key, name: f.label })),
          customValues: data.customValues.map((v) => ({ id: v.key, name: v.name })),
          workflowEmails: data.workflowEmails.map((w) => ({ id: w.id, name: w.status === "active" ? w.name : `${w.name} (${w.status})`, emails: w.emails })),
          emailTemplates: data.emailTemplates.map((t) => ({ id: t.id, name: t.name })),
          broadcasts: data.broadcastList.filter((b) => b.channel !== "whatsapp").map((b) => ({ id: b.id, name: b.name })),
          contactFields: data.contactFields.map((f) => ({ id: f.key, name: f.label, type: f.type, options: f.options })),
          people: data.people.map((p) => ({ id: p.userId, name: p.name })),
          whatsapp: [...new Set(data.channels.flatMap((c) => (c.kind === "whatsapp_qr" ? ["qr" as const] : c.kind === "whatsapp" ? ["api" as const] : [])))],
          qrNumbers: data.channels
            .filter((c) => c.kind === "whatsapp_qr")
            .map((c) => ({ id: c.id, name: [data.people.find((p) => p.userId === c.ownerUserId)?.name ?? (c.ownerUserId ? "Team member" : "Shared line"), /\d/.test(c.address) ? c.address : null].filter(Boolean).join(" · ") })),
          agencyId: ctx.agency.id,
          teamPhones: Object.fromEntries(phones),
          waLines: data.channels
            .filter((c) => c.kind === "whatsapp_qr" || c.kind === "whatsapp")
            .map((c) => {
              const settings = (c.settings ?? {}) as Record<string, unknown>;
              const own = /\d{6}/.test(c.address.replace(/\D/g, "")) ? c.address : null;
              const who = c.kind === "whatsapp" ? null : (data.people.find((p) => p.userId === c.ownerUserId)?.name ?? (c.ownerUserId ? "Team member" : "Shared line"));
              return {
                id: c.id,
                via: c.kind === "whatsapp" ? ("api" as const) : ("qr" as const),
                name: [who, own].filter(Boolean).join(" · ") || "WhatsApp number",
                phone: own ? teamPhone(`+${own.replace(/\D/g, "")}`) : null,
                isDefault: c.isDefault,
                up: c.kind === "whatsapp" ? settings.registration !== "pending" : settings.status === "connected",
              };
            }),
          pipelines: data.pipelines.map((p) => ({ id: p.id, name: p.name, stages: p.stages.map((s) => ({ id: s.id, name: s.name })) })),
          datasets: data.datasets.map((d) => ({ id: d.id, name: d.name, test: Boolean(d.testEventCode), enabled: d.enabled, hasToken: d.hasToken })),
          funnel: data.funnel,
          socialAccounts: data.socialAccounts.map((a) => ({ id: a.id, name: a.username ? `${a.name} (@${a.username})` : a.name, platform: a.platform })),
          socialPosts: data.socialPosts,
          leadForms: data.leadForms,
          leadsOn: socialLeadsEnabled(),
        }}
      />
    </>
  );
}
