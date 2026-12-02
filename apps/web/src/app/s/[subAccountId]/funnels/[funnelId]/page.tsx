import { canManage, FUNNEL_KINDS, getFunnel, listCalendars, listProducts } from "@asr/core";
import { ArrowLeft, ExternalLink, FileText, Link2, MonitorPlay, Trash2 } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { deleteFunnelAction } from "../actions";
import { Checklist, FunnelSettingsForm, PublishButton } from "./funnel-panels";

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; funnelId: string }> }) {
  const { subAccountId, funnelId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(funnelId)) return {};
  const f = await asUser((tx) => getFunnel(tx, subAccountId, funnelId)).catch(() => null);
  return { title: f ? f.name : "Funnel" };
}

export default async function FunnelPage({ params }: { params: Promise<{ subAccountId: string; funnelId: string }> }) {
  const { subAccountId, funnelId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(funnelId)) notFound();
  const f = await asUser((tx) => getFunnel(tx, subAccountId, funnelId));
  if (!f) notFound();
  const admin = canManage(ctx.level);
  const [calendars, products] = await Promise.all([
    asUser((tx) => listCalendars(tx, subAccountId)).catch(() => []),
    asUser((tx) => listProducts(tx, subAccountId)).catch(() => []),
  ]);
  const origin = await requestOrigin();
  const base = `/s/${subAccountId}`;
  const webinarType = f.type === "free_webinar" || f.type === "paid_webinar";
  const fill = (url: string | null) => (url ?? "").replace(/\{\{\s*funnel\.([a-z_]+)\s*\}\}/g, (_, k: string) => f.merge[k] ?? "");

  return (
    <>
      <Link href={`${base}/funnels`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Funnels
      </Link>
      <PageHeader
        title={f.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {FUNNEL_KINDS[f.type]?.label ?? f.type}
            {f.status === "published" ? <Badge tone="success">Live</Badge> : <Badge>Draft: nothing sends yet</Badge>}
            {f.merge.event_start ? <span className="text-muted">· {f.merge.event_start}</span> : null}
          </span>
        }
        actions={
          <span className="flex items-center gap-2">
            {f.type === "cam" ? (
              <Link href={`${base}/project-studio?funnel=${f.id}`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium text-ink hover:border-brand">
                Generate pages with AI
              </Link>
            ) : null}
            {admin ? <PublishButton subAccountId={subAccountId} funnelId={f.id} published={f.status === "published"} /> : null}
          </span>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Steps" description="Visitors move through these in order." />
            <CardBody className="p-0">
              <ol className="divide-y divide-line">
                {f.steps.map((s, i) => (
                  <li key={s.id} className="flex items-center gap-3 px-5 py-3">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold text-muted">{i + 1}</span>
                    {s.kind === "page" ? <FileText className="size-4 text-subtle" /> : s.kind === "webinar" ? <MonitorPlay className="size-4 text-subtle" /> : <Link2 className="size-4 text-subtle" />}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-ink">{s.name}</span>
                      <span className="block truncate text-xs text-muted">
                        {s.kind === "page" && s.slug
                          ? `/${s.slug} · ${s.publishedAt ? "published" : "draft"}`
                          : s.kind === "webinar"
                            ? f.settings.room === "in_app"
                              ? "Our webinar room: each registrant gets their own link"
                              : fill(s.url) || `Add the ${f.settings.room === "zoom" ? "Zoom" : "Meet"} link in settings`
                            : fill(s.url) || "Add the link in settings"}
                      </span>
                    </span>
                    {s.kind === "page" && s.pageId ? (
                      <span className="flex shrink-0 items-center gap-3 text-sm">
                        <Link href={`${base}/pages/${s.pageId}`} className="font-medium text-brand hover:underline">
                          Edit page
                        </Link>
                        {s.publishedAt && s.slug ? (
                          <a href={`${origin}/p/${subAccountId}/${s.slug}`} target="_blank" rel="noreferrer" className="text-muted hover:text-ink" aria-label="Open the live page">
                            <ExternalLink className="size-4" />
                          </a>
                        ) : null}
                      </span>
                    ) : s.kind === "webinar" && f.webinar ? (
                      <Link href={`${base}/webinars/${f.webinar.id}`} className="shrink-0 text-sm font-medium text-brand hover:underline">
                        Open webinar
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ol>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Settings" description="Used across the pages and messages as {{funnel.*}}, and saved to the custom values whatsapp_group_link, join_link, replay_link, offer_link and host_name." />
            <CardBody>
              <FunnelSettingsForm
                subAccountId={subAccountId}
                funnelId={f.id}
                type={f.type}
                initial={f.settings}
                webinar={webinarType}
                canEdit={admin}
                published={f.status === "published"}
                calendars={calendars.map((c) => ({ id: c.id, name: c.name }))}
                products={products.map((p) => ({ id: p.id, name: p.name }))}
              />
            </CardBody>
          </Card>

          {f.whatsappTemplates.length ? (
            <Card>
              <CardHeader title="WhatsApp templates to submit" description="Create these in WhatsApp → Templates (language English) and wait for Meta's approval. Until then those messages are skipped." />
              <CardBody className="space-y-3">
                {f.whatsappTemplates.map((t) => (
                  <div key={t.name} className="rounded-lg border border-line p-3">
                    <p className="font-mono text-sm font-medium text-ink">
                      {t.name} <span className="font-sans text-xs font-normal text-muted">· {t.category.toLowerCase()}</span>
                    </p>
                    <p className="mt-1 text-sm whitespace-pre-line text-muted">{t.body}</p>
                  </div>
                ))}
              </CardBody>
            </Card>
          ) : null}
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Setup checklist" />
            <CardBody>
              <Checklist subAccountId={subAccountId} funnelId={f.id} items={f.checklist} canEdit={admin} />
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="What this funnel created" />
            <CardBody className="space-y-4 text-sm">
              {f.forms.length ? (
                <div>
                  <p className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Forms</p>
                  {f.forms.map((x) => (
                    <Link key={x.id} href={`${base}/forms/${x.id}`} className="flex items-center justify-between py-0.5 text-ink hover:underline">
                      {x.name} <Badge tone={x.status === "active" ? "success" : "neutral"}>{x.status === "active" ? "On" : "Paused"}</Badge>
                    </Link>
                  ))}
                </div>
              ) : null}
              {f.workflows.length ? (
                <div>
                  <p className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Automations</p>
                  {f.workflows.map((x) => (
                    <Link key={x.id} href={`${base}/automations/${x.id}`} className="flex items-center justify-between gap-2 py-0.5 text-ink hover:underline">
                      <span className="truncate">{x.name.replace(`${f.name}: `, "")}</span>
                      <Badge tone={x.status === "active" ? "success" : "neutral"}>{x.status === "active" ? "On" : x.status === "paused" ? "Paused" : "Draft"}</Badge>
                    </Link>
                  ))}
                </div>
              ) : null}
              {f.pipeline ? (
                <div>
                  <p className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Pipeline</p>
                  <Link href={`${base}/opportunities?pipeline=${f.pipeline.id}`} className="text-ink hover:underline">
                    {f.pipeline.name}
                  </Link>
                </div>
              ) : null}
              {f.webinar ? (
                <div>
                  <p className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Webinar</p>
                  <Link href={`${base}/webinars/${f.webinar.id}`} className="text-ink hover:underline">
                    {f.webinar.title}
                  </Link>
                  <p className="text-xs text-muted">Its own reminder emails are off: the funnel&apos;s automations send them.</p>
                </div>
              ) : null}
              {f.tags.length ? (
                <div>
                  <p className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Tags</p>
                  <div className="flex flex-wrap gap-1">
                    {f.tags.map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </div>
                </div>
              ) : null}
            </CardBody>
          </Card>

          {admin ? (
            <Dialog
              trigger={
                <button type="button" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-danger">
                  <Trash2 className="size-4" /> Delete funnel
                </button>
              }
              title="Delete this funnel?"
              description="Only the funnel itself is deleted. Its pages, forms, automations, pipeline and webinar stay, so nothing a contact relies on breaks; delete those separately if you want."
            >
              <ActionForm action={deleteFunnelAction.bind(null, subAccountId, f.id)}>
                <div className="flex justify-end">
                  <SubmitButton variant="danger">Delete funnel</SubmitButton>
                </div>
              </ActionForm>
            </Dialog>
          ) : null}
        </div>
      </div>
    </>
  );
}
