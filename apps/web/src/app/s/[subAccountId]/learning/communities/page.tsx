import { listDomains, portalUrl } from "@asr/core";
import { Globe2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, buttonClass, Card, Field } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";
import { createPortalAction, pickPortalAction, renamePortalAction, setPortalStatusAction } from "./actions";

export const metadata = { title: "Communities · Courses & Community" };

/**
 * The Communities tab (docs/MULTI-PORTAL.md "In the CRM"): the account's member portals, for example India and US, or
 * VIP and General. Each has its own branding, address, domain, courses, groups and members; the area shows the one
 * picked here. Account admins add, rename, archive and restore them.
 */
export default async function LearningCommunitiesPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ archived?: string | string[] }> }) {
  const { subAccountId } = await params;
  const { archived: archivedId } = await searchParams;
  const ctx = await requireLearning(subAccountId);
  const origin = await requestOrigin();
  const { links, domains } = await asUser(async (tx) => ({
    links: Object.fromEntries(await Promise.all(ctx.portals.map(async (p) => [p.id, await portalUrl(tx, p.id, origin)] as const))) as Record<string, string>,
    domains: await listDomains(tx, subAccountId).catch(() => []),
  }));
  const create = ctx.manager ? (
    <FormDialog
      trigger="New community"
      title="New community"
      description="A separate member portal with its own branding, address or domain, courses, groups and members. People sign in to each one on its own."
      action={createPortalAction.bind(null, subAccountId)}
      submitLabel="Create community"
    >
      <Field label="Name" name="name" required autoFocus maxLength={80} placeholder="e.g. VIP, or US members" hint="Your team's name for it. Members see the name you set in its Branding." />
    </FormDialog>
  ) : null;
  // Sent here by "Open member portal" for an archived community (open-portal), which doesn't open.
  const archived = typeof archivedId === "string" ? ctx.portals.find((p) => p.id === archivedId && p.status === "archived") : undefined;
  const first = ctx.portals.find((p) => p.first);
  return (
    <div className="space-y-4" data-testid="communities-list">
      {archived ? (
        <div className="rounded-xl border border-warning/40 bg-warning/10 p-5" data-testid="community-archived-notice" role="status">
          <h2 className="font-semibold text-ink">This community is archived</h2>
          <p className="mt-1 text-sm text-muted">
            {archived.name}&apos;s member portal doesn&apos;t open while it&apos;s archived, for members or your team.{" "}
            {ctx.manager ? "Restore it below to open it again." : "An account admin can restore it here."}
          </p>
          {first ? (
            <a href={`/s/${subAccountId}/open-portal`} className={`${buttonClass("secondary", "sm")} mt-3`}>
              Open {first.name}
            </a>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted">
          Each community is its own member portal. Buying or being given one of its courses makes someone a member of that community only.
        </p>
        {create}
      </div>
      <Card>
        <ul className="divide-y divide-line">
          {ctx.portals.map((p) => {
            const domain = domains.find((d) => d.portalId === p.id && d.purpose === "portal");
            const current = p.id === ctx.portal.id;
            return (
              <li key={p.id} className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center" data-testid={`community-${p.id}`}>
                <div className="min-w-0 lg:w-64 lg:shrink-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-ink">{p.name}</p>
                    {current ? <Badge tone="brand">Working on</Badge> : null}
                    {p.first ? <Badge>First</Badge> : null}
                    {p.status === "archived" ? <Badge tone="warning">Archived</Badge> : null}
                  </div>
                  {domain ? (
                    <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted"><Globe2 className="size-3" aria-hidden />{domain.hostname}{domain.status === "active" ? "" : " (connecting)"}</p>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">{p.status === "active" ? <CopyLink url={links[p.id] ?? ""} label={`${p.name} portal link`} qrName={`portal-${p.name}`} /> : <p className="text-sm text-muted">Its portal doesn&apos;t open while it&apos;s archived.</p>}</div>
                <div className="flex flex-wrap items-center gap-2">
                  {p.status === "active" && !current ? (
                    <form action={pickPortalAction.bind(null, subAccountId, p.id)}>
                      <button type="submit" className={buttonClass("secondary", "sm")}>Work on this</button>
                    </form>
                  ) : null}
                  {ctx.manager ? (
                    <FormDialog trigger="Rename" triggerVariant="ghost" triggerSize="sm" title={`Rename ${p.name}`} action={renamePortalAction.bind(null, subAccountId, p.id)} submitLabel="Save">
                      <Field label="Name" name="name" required defaultValue={p.name} maxLength={80} />
                    </FormDialog>
                  ) : null}
                  {ctx.manager && !p.first ? (
                    <ActionForm action={setPortalStatusAction.bind(null, subAccountId, p.id, p.status === "active" ? "archived" : "active")}>
                      <SubmitButton
                        size="sm"
                        variant="ghost"
                        className={p.status === "active" ? "text-danger" : undefined}
                        confirm={p.status === "active" ? `Archive ${p.name}? Its portal, address and domain stop opening and members can't sign in there. Nothing is deleted; you can restore it.` : undefined}
                      >
                        {p.status === "active" ? "Archive" : "Restore"}
                      </SubmitButton>
                    </ActionForm>
                  ) : ctx.manager ? (
                    <p className="text-xs text-muted">Your first community can&apos;t be archived.</p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
