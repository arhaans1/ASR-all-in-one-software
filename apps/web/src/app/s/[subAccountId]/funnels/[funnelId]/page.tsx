import { cache } from "react";
import { canEditCustomCode, canManage, FORM_FONTS, formatMoney, FUNNEL_KINDS, funnelGateway, listFunnelCopyTargets, funnelStats, getFunnel, PAYMENT_PROVIDERS, getFunnelLook, idleFormAutomations, listCalendars, listDomains, listMetaDatasets, listPages, listProducts, oneByOne, optInRate, reportDays, type ReportDays } from "@asr/core";
import { ArrowLeft, ExternalLink, Trash2 } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Input, Label, PageHeader, Select, table } from "@/components/ui";
import { RangeTabs } from "@/components/range-tabs";
import { cn } from "@/components/ui/cn";
import type { AutoMetaSettings } from "@asr/core/meta-event-schema";
import { funnelStepPageType } from "@asr/core/funnel-settings";
import { Dialog } from "@/components/ui/overlay";
import { IdleAutomationsNotice } from "@/components/automations/idle-automations-notice";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { MetaDatasetsCard, TrackingCodeForm, TrackingDomainNote } from "@/components/tracking/tracking-forms";
import { saveFunnelTrackingAction } from "../../pages/tracking/actions";
import { copyFunnelToAccountAction, deleteFunnelAction, duplicateFunnelAction, setFunnelLookAction } from "../actions";
import { CopyToAccountButton } from "./copy-to-account";
import { DuplicateButton } from "@/components/duplicate-button";
import { Checklist, FunnelSettingsForm, GatewayPicker, PublishButton } from "./funnel-panels";
import { StepsEditor, type EditorStep } from "./steps-editor";

const TABS = [
  ["overview", "Overview"],
  ["stats", "Stats"],
  ["settings", "Settings"],
  ["products", "Products"],
  ["tracking", "Tracking"],
  ["publishing", "Publishing"],
] as const;
type Tab = (typeof TABS)[number][0];

/** The funnel, loaded once per request for both the title and the page. */
const loadFunnel = cache((subAccountId: string, funnelId: string) => asUser((tx) => getFunnel(tx, subAccountId, funnelId)));

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; funnelId: string }> }) {
  const { subAccountId, funnelId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(funnelId)) return {};
  const f = await loadFunnel(subAccountId, funnelId).catch(() => null);
  return { title: f ? f.name : "Funnel" };
}

export default async function FunnelPage({ params, searchParams }: { params: Promise<{ subAccountId: string; funnelId: string }>; searchParams: Promise<{ tab?: string; days?: string }> }) {
  const { subAccountId, funnelId } = await params;
  const q = await searchParams;
  const tab: Tab = TABS.some(([k]) => k === q.tab) ? (q.tab as Tab) : "overview";
  const validId = /^[0-9a-f-]{36}$/i.test(funnelId);
  // The funnel, calendars and products load while the access check runs (RLS applies).
  const funnel = startLoading(validId ? loadFunnel(subAccountId, funnelId) : Promise.resolve(null));
  const lists = startLoading(
    Promise.all([
      asUser((tx) => listCalendars(tx, subAccountId)).catch(() => []),
      asUser((tx) => listProducts(tx, subAccountId)).catch(() => []),
      // "Add step → copy of a page": the account's pages (only titles and ids).
      asUser((tx) => listPages(tx, subAccountId)).then((ps) => ps.map((p) => ({ id: p.id, title: p.title }))).catch(() => []),
    ]),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  if (!validId) notFound();
  const f = await funnel();
  if (!f) notFound();
  const admin = canManage(ctx.level);
  // Forms taking submissions whose automations are off (draft or paused): their submissions go nowhere.
  const liveForms = f.forms.filter((x) => x.status === "active").map((x) => x.id);
  const idle = liveForms.length ? await asUser((tx) => idleFormAutomations(tx, subAccountId, liveForms)).catch(() => []) : [];
  const [calendars, products, accountPages] = await lists();
  // Funnel look: starts from the first section page's theme (only admins can change it).
  const look = tab === "overview" && admin ? await asUser((tx) => getFunnelLook(tx, subAccountId, f.id)).catch(() => null) : null;
  // The checkout's payment gateway (the funnel's own product): owners are warned until it's connected.
  const checkoutProduct = f.assets.productId || f.settings.offerProductId;
  const gateway = admin && checkoutProduct ? await asUser((tx) => funnelGateway(tx, subAccountId, checkoutProduct)).catch(() => null) : null;
  const gatewayMissing = gateway !== null && !gateway.connected.includes(gateway.provider);
  // Other client accounts of the agency this admin manages (Copy to account).
  const copyTargets = admin ? await asUser((tx) => listFunnelCopyTargets(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId })).catch(() => []) : [];
  const origin = await requestOrigin();
  const base = `/s/${subAccountId}`;
  const webinarType = f.type === "free_webinar" || f.type === "paid_webinar";
  const fill = (url: string | null) => (url ?? "").replace(/\{\{\s*funnel\.([a-z_]+)\s*\}\}/g, (_, k: string) => f.merge[k] ?? "");
  // Paid VSL: the owner can try the locked watch page (draft, signed in) without paying.
  const watchPageId = f.type === "paid_vsl_call" ? (f.steps.find((s) => s.key === "watch")?.pageId ?? null) : null;
  const offer = f.settings.offerProductId ? (products.find((p) => p.id === f.settings.offerProductId) ?? null) : null;
  const editorSteps: EditorStep[] = f.steps.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind,
    pageType: s.kind === "page" ? funnelStepPageType(s.key) : null,
    url: s.url,
    slug: s.slug,
    pageId: s.pageId,
    publishedAt: s.publishedAt ? s.publishedAt.toISOString() : null,
    detail:
      s.kind === "webinar"
        ? f.settings.room === "in_app"
          ? "Our webinar room: each registrant gets their own link"
          : fill(s.url) || `Add the ${f.settings.room === "zoom" ? "Zoom" : "Meet"} link in settings`
        : fill(s.url) || (s.url ? `${s.url} (set it in Settings)` : "Add the link"),
    webinarHref: s.kind === "webinar" && f.webinar ? `${base}/webinars/${f.webinar.id}` : null,
  }));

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
            {admin && watchPageId ? (
              <a href={`/preview/${subAccountId}/${watchPageId}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium text-ink hover:border-brand">
                Preview watch page
              </a>
            ) : null}
            {admin ? <DuplicateButton action={duplicateFunnelAction.bind(null, subAccountId, f.id)} /> : null}
            {admin && copyTargets.length ? <CopyToAccountButton accounts={copyTargets} action={copyFunnelToAccountAction.bind(null, subAccountId, f.id)} /> : null}
            {admin ? <PublishButton subAccountId={subAccountId} funnelId={f.id} published={f.status === "published"} /> : null}
          </span>
        }
      />

      <IdleAutomationsNotice subAccountId={subAccountId} automations={idle} funnelDraft={f.status !== "published"} />
      {gateway && gatewayMissing ? (
        <div role="status" data-gateway-missing className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink">
          <p className="font-medium">{gateway.connected.length ? `The checkout uses ${PAYMENT_PROVIDERS[gateway.provider]}, which isn't connected` : "Connect a payment gateway before going live"}</p>
          <p className="mt-0.5 text-muted">
            Until then the checkout says &ldquo;This product isn&apos;t available for purchase right now&rdquo;. Connect {gateway.connected.length ? PAYMENT_PROVIDERS[gateway.provider] : `one (${Object.values(PAYMENT_PROVIDERS).join(", ")})`} in{" "}
            <Link href={`${base}/payments`} className="font-medium text-ink underline underline-offset-2">
              Payments → Connect
            </Link>
            {f.type === "paid_vsl_call" && gateway.connected.length ? (
              <>
                , or pick a connected gateway on the{" "}
                <Link href={`${base}/funnels/${f.id}?tab=settings`} className="font-medium text-ink underline underline-offset-2">
                  Settings
                </Link>{" "}
                tab
              </>
            ) : null}
            .
          </p>
        </div>
      ) : null}
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-line" aria-label="Funnel sections">
        {TABS.map(([key, label]) => (
          <Link key={key} href={key === "overview" ? `${base}/funnels/${f.id}` : `${base}/funnels/${f.id}?tab=${key}`} aria-current={tab === key ? "page" : undefined} className={cn("-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap", tab === key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
            {label}
          </Link>
        ))}
      </nav>

      {tab === "overview" ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <Card>
            <CardHeader title="Steps" description="Visitors move through these in order. Each form sends people to the next step after the page it's on." />
            <CardBody className="p-0">
              <StepsEditor subAccountId={subAccountId} funnelId={f.id} origin={origin} steps={editorSteps} canEdit={admin} live={f.status === "published"} scratch={f.type === "blank"} pages={admin ? accountPages : []} />
            </CardBody>
          </Card>
          <div className="space-y-6">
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

            {look?.theme ? (
              <Card>
                <CardHeader
                  title="Funnel look"
                  description={`Colour, style and fonts for all ${look.sectionPages} page${look.sectionPages === 1 ? "" : "s"} of this funnel at once${look.htmlPages ? " (website pages keep their own)" : ""}. Changes the drafts; publish the funnel to make it live.`}
                />
                <CardBody>
                  <ActionForm action={setFunnelLookAction.bind(null, subAccountId, f.id)} className="space-y-3" successMessage="Look set.">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="look-color">Brand colour</Label>
                        <Input id="look-color" name="primaryColor" type="color" defaultValue={look.theme.primaryColor} className="h-9 p-1" />
                      </div>
                      <div>
                        <Label htmlFor="look-style">Style</Label>
                        <Select id="look-style" name="style" defaultValue={look.theme.style}>
                          <option value="light">Light</option>
                          <option value="dark">Dark</option>
                        </Select>
                      </div>
                      <div className="col-span-2">
                        <Label htmlFor="look-font">Font</Label>
                        <Select id="look-font" name="font" defaultValue={look.theme.font}>
                          <option value="sans">Modern font</option>
                          <option value="serif">Classic font</option>
                        </Select>
                      </div>
                      <div>
                        <Label htmlFor="look-heading" hint="Any Google font">Headings</Label>
                        <Input id="look-heading" name="headingFont" list="look-fonts" defaultValue={look.theme.headingFont ?? ""} placeholder="Default" maxLength={40} />
                      </div>
                      <div>
                        <Label htmlFor="look-body" hint="Any Google font">Text</Label>
                        <Input id="look-body" name="bodyFont" list="look-fonts" defaultValue={look.theme.bodyFont ?? ""} placeholder="Default" maxLength={40} />
                      </div>
                    </div>
                    <datalist id="look-fonts">
                      {FORM_FONTS.map((x) => (
                        <option key={x} value={x} />
                      ))}
                    </datalist>
                    <div className="flex justify-end">
                      <SubmitButton>Apply to all pages</SubmitButton>
                    </div>
                  </ActionForm>
                </CardBody>
              </Card>
            ) : null}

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
      ) : null}

      {tab === "stats" ? <FunnelStatsTab subAccountId={subAccountId} funnelId={f.id} days={reportDays(q.days)} base={`${base}/funnels/${f.id}`} /> : null}

      {tab === "settings" ? (
        <div className="max-w-3xl space-y-6">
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
                watchPageId={f.type === "paid_vsl_call" ? (f.steps.find((st) => st.key === "watch")?.pageId ?? null) : null}
              />
            </CardBody>
          </Card>

          {f.type === "paid_vsl_call" && gateway ? (
            <Card>
              <CardHeader title="Payment gateway" description="The funnel's product is paid through this gateway, into your own account." />
              <CardBody>
                <GatewayPicker subAccountId={subAccountId} funnelId={f.id} provider={gateway.provider} gateways={Object.entries(PAYMENT_PROVIDERS).map(([key, name]) => ({ key, name, connected: gateway.connected.includes(key as typeof gateway.provider) }))} canEdit={admin} />
              </CardBody>
            </Card>
          ) : null}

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
      ) : null}

      {tab === "products" ? (
        <div className="max-w-3xl space-y-6">
          <Card>
            <CardHeader title="The funnel's product" description="Payments for this product move the funnel's deals (bought, won). Pick it under Settings." actions={admin ? <Link href={`${base}/funnels/${f.id}?tab=settings`} className="text-sm font-medium text-brand hover:underline">Change</Link> : null} />
            <CardBody>
              {offer ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-ink">{offer.name}</p>
                    <p className="text-xs text-muted">
                      {formatMoney(offer.amount, offer.currency)}
                      {offer.billing === "subscription" ? ` every ${(offer.billingIntervalCount ?? 1) > 1 ? `${offer.billingIntervalCount} ` : ""}${offer.billingInterval}${(offer.billingIntervalCount ?? 1) > 1 ? "s" : ""}` : offer.billing === "instalments" ? ` × ${offer.instalmentCount} instalments` : " once"}
                      {offer.status !== "active" ? " · not on sale" : ""}
                    </p>
                  </div>
                  <span className="flex items-center gap-3 text-sm">
                    <a href={`${origin}/pay/${offer.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-ink">
                      <ExternalLink className="size-4" /> Checkout page
                    </a>
                    <Link href={`${base}/payments`} className="font-medium text-brand hover:underline">
                      Payments
                    </Link>
                  </span>
                </div>
              ) : (
                <p className="text-sm text-muted">{f.settings.offerProductId ? "The product picked in Settings no longer exists." : "No product picked: payments for any product are counted."}</p>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Checkout and offer steps" description="Where the funnel sends people to pay. Edit the links on the Overview tab or in Settings (offer link, price)." />
            <CardBody className="space-y-2 text-sm">
              {f.steps.filter((s) => s.kind === "checkout" || s.kind === "link").length ? (
                f.steps
                  .filter((s) => s.kind === "checkout" || s.kind === "link")
                  .map((s) => (
                    <p key={s.id} className="flex justify-between gap-3">
                      <span className="text-ink">{s.name}</span>
                      <span className="truncate text-muted">{fill(s.url) || "No link yet"}</span>
                    </p>
                  ))
              ) : (
                <p className="text-muted">This funnel has no checkout or link steps.</p>
              )}
              {f.settings.price ? <p className="text-xs text-muted">Price shown on the pages: {f.settings.price}</p> : null}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === "tracking" ? <FunnelTracking subAccountId={subAccountId} funnelId={f.id} admin={admin} initial={{ metaDatasetId: f.settings.metaDatasetId, headCode: f.settings.headCode, bodyCode: f.settings.bodyCode, autoEvents: f.settings.autoEvents }} /> : null}

      {tab === "publishing" ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <Card>
            <CardHeader title={f.status === "published" ? "Live" : "Draft"} description={f.status === "published" ? "Pages are published, forms and automations are on." : "Publishing publishes every page, turns on the forms and automations, and opens the webinar."} actions={admin ? <PublishButton subAccountId={subAccountId} funnelId={f.id} published={f.status === "published"} /> : null} />
            <CardBody className="p-0">
              <ul className="divide-y divide-line text-sm">
                {f.steps
                  .filter((s) => s.kind === "page" && s.slug)
                  .map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 px-5 py-3">
                      <span className="min-w-0">
                        <span className="block font-medium text-ink">{s.name}</span>
                        <span className="block truncate font-mono text-xs text-muted">{`${origin}/p/${subAccountId}/${s.slug}`}</span>
                      </span>
                      {s.publishedAt ? (
                        <a href={`${origin}/p/${subAccountId}/${s.slug}`} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-muted hover:text-ink">
                          <ExternalLink className="size-4" /> Open
                        </a>
                      ) : (
                        <Badge>Draft</Badge>
                      )}
                    </li>
                  ))}
              </ul>
              <p className="border-t border-line px-5 py-3 text-xs text-muted">
                On your own domain the same pages are at <span className="font-mono">yourdomain.com/&lt;address&gt;</span>. Connect one under{" "}
                <Link href={`${base}/pages/domains`} className="text-brand hover:underline">
                  Pages → Domains
                </Link>
                .
              </p>
            </CardBody>
          </Card>
          <div className="space-y-6">
            <Card>
              <CardHeader title="Setup checklist" />
              <CardBody>
                <Checklist subAccountId={subAccountId} funnelId={f.id} items={f.checklist} canEdit={admin} />
              </CardBody>
            </Card>

          </div>
        </div>
      ) : null}
    </>
  );
}

/** The funnel's Meta dataset (else the site's) and head / body code for all its pages. */
async function FunnelTracking({ subAccountId, funnelId, admin, initial }: { subAccountId: string; funnelId: string; admin: boolean; initial: { metaDatasetId: string; headCode: string; bodyCode: string; autoEvents?: AutoMetaSettings } }) {
  const [datasets, canCode, domains] = await asUser((tx) =>
    oneByOne(() => listMetaDatasets(tx, subAccountId), () => canEditCustomCode(tx, subAccountId), () => admin ? listDomains(tx, subAccountId).catch(() => []) : []),
  );
  return (
    <div className="max-w-3xl space-y-6">
      <TrackingDomainNote subAccountId={subAccountId} hasDomain={domains.some((d) => d.status === "active")} />
      <Card>
        <CardHeader
          title="Funnel tracking"
          description={
            <>
              Loaded on every page of this funnel, after the site-wide code from{" "}
              <Link href={`/s/${subAccountId}/pages/tracking`} className="text-brand hover:underline">
                Pages → Tracking
              </Link>
              .
            </>
          }
        />
        <CardBody>
          <TrackingCodeForm action={saveFunnelTrackingAction.bind(null, subAccountId, funnelId)} datasets={datasets} initial={initial} canCode={canCode} canSave={admin} datasetChoice="funnel" />
        </CardBody>
      </Card>
      {admin ? <MetaDatasetsCard subAccountId={subAccountId} datasets={datasets} /> : null}
    </div>
  );
}

const num = (v: number) => v.toLocaleString("en-IN");
const money = (r: Record<string, number>) => {
  const parts = Object.entries(r).filter(([, v]) => v !== 0).map(([c, v]) => formatMoney(v, c));
  return parts.length ? parts.join(" + ") : "—";
};

/** Each step's views, unique visitors, opt-ins and sales for 7, 30 or 90 days (docs/FUNNELS.md "Stats"). */
async function FunnelStatsTab({ subAccountId, funnelId, days, base }: { subAccountId: string; funnelId: string; days: ReportDays; base: string }) {
  const s = await asUser((tx) => funnelStats(tx, subAccountId, funnelId, days));
  return (
    <Card>
      <CardHeader
        title="Stats"
        description="Views and unique visitors are counted by the published pages (robots and the app's previews aren't). Opt-ins are forms, webinar sign-ups and bookings made on the page; sales are its visitors who paid afterwards, after refunds. In the account's time zone."
        actions={<RangeTabs base={base} days={days} query="tab=stats" />}
      />
      <CardBody className="p-0">
        <div className="overflow-x-auto">
          <table className={table.table} data-funnel-stats>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Step</th>
                <th className={`${table.th} text-right`}>Views</th>
                <th className={`${table.th} text-right`}>Unique</th>
                <th className={`${table.th} text-right`}>Opt-ins</th>
                <th className={`${table.th} text-right`}>Opt-in rate</th>
                <th className={`${table.th} text-right`}>Sales</th>
                <th className={`${table.th} text-right`}>Revenue</th>
              </tr>
            </thead>
            <tbody>
              {s.steps.map((x) => (
                <tr key={x.stepId} data-step={x.name} className={table.row}>
                  <td className={table.td}>
                    <span className="font-medium text-ink">{x.name}</span>
                    {x.kind === "checkout" ? <span className="block text-xs text-muted">Paid orders of the funnel&apos;s product</span> : x.pageId ? null : <span className="block text-xs text-muted">Not a page: no views</span>}
                  </td>
                  <td className={`${table.td} text-right tabular-nums`}>{x.views === null ? "—" : num(x.views)}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{x.uniques === null ? "—" : num(x.uniques)}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{x.optIns === null ? "—" : num(x.optIns)}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{x.uniques ? `${(optInRate(x) * 100).toFixed(1)}%` : "—"}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{x.pageId || x.kind === "checkout" ? num(x.sales) : "—"}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{money(x.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {s.steps.length === 0 ? <p className="p-5 text-sm text-muted">This funnel has no steps.</p> : null}
      </CardBody>
    </Card>
  );
}
