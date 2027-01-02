import { getDatabase, withService } from "@asr/db";
import { AI_AGENT_PRODUCT_KEYS, AI_AGENT_PRODUCTS, aiAgentAgencies, countOpenInvitations, isPlatformOwner, listAllAgencies, mySupportGrants, notetakerAgencies, planOf, platformEmailUsage, PLAN_KEYS, PLANS, RESTORE_DAYS } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { InvitePhoneField } from "@/components/invite-phone-field";
import { FormDialog } from "@/components/form-dialog";
import { buttonClass } from "@/components/ui/button";
import { AppShell } from "@/components/shell/app-shell";
import { Badge, Card, Field, formatDate, inputClass, PageHeader, SelectField, table } from "@/components/ui";
import { asSuperAdmin, requireUser } from "@/lib/session";
import { BrandColorField } from "@/components/brand-color-field";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { activateInvitationsAction, archiveAgencyAction, createAgencyWithOwnerAction, ownerCloseAction, ownerOpenAction, restoreAgencyAction, sendTestEmailAction, setAgencyPlanAction, setAiAgentAgencyAction, setNotetakerAgencyAction, updateAgencyAction } from "./actions";
import { DEFAULT_TIME_ZONE, SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { accountHome } from "@/lib/account-home";

export const metadata = { title: "Super admin" };

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = ((await searchParams).q ?? "").trim();
  // The super-admin check and the page's data in one transaction.
  const me = await requireUser();
  const [all, grants, owner, emailUse, notetaker, agents] = await asSuperAdmin(async (tx) => [await listAllAgencies(tx), await mySupportGrants(tx), await isPlatformOwner(tx), await platformEmailUsage(tx), await notetakerAgencies(tx), await aiAgentAgencies(tx)] as const);
  // Only after the super-admin check above.
  const waiting = await countOpenInvitations((fn) => withService(getDatabase(), fn)).catch(() => ({ open: 0, expired: 0 }));
  const agencies = all.filter((a) => !a.deletedAt);
  const deleted = all.filter((a) => a.deletedAt);
  // Search by agency name or address (slug).
  const needle = q.toLowerCase();
  const shown = needle ? agencies.filter((a) => a.name.toLowerCase().includes(needle) || a.slug.toLowerCase().includes(needle)) : agencies;
  // ASR's billing paused these for a failed renewal: their client accounts are closed until they pay.
  const paused = agencies.filter((a) => a.billingPausedAt);
  const openNow = new Set(grants.filter((g) => !g.sub_account_id).map((g) => g.agency_id));
  const totals = {
    agencies: agencies.length,
    clients: agencies.reduce((n, a) => n + a.subAccounts, 0),
    members: agencies.reduce((n, a) => n + a.members, 0),
  };

  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <PageHeader
        title="All agencies"
        description="Every agency on the platform."
        actions={
          <div className="flex flex-wrap items-start gap-2">
          {owner ? (
            <>
              <Link href="/admin/revenue" className={buttonClass("secondary")}>
                Platform revenue
              </Link>
              <Link href="/admin/gst" className={buttonClass("secondary")}>
                GST invoices
              </Link>
              <Link href="/admin/super-admins" className={buttonClass("secondary")}>
                Super admins
              </Link>
            </>
          ) : null}
          <ConfirmDialog
            trigger="Send test email"
            triggerVariant="secondary"
            triggerSize="md"
            danger={false}
            title="Send a test email?"
            description={me.email ? `A test of platform email (sign-in help and welcome emails) goes to ${me.email}, through Resend.` : "Your account has no email address to send it to."}
            action={sendTestEmailAction}
            confirmLabel="Send test email"
          />
          {waiting.open + waiting.expired > 0 ? (
            <FormDialog
              trigger={`Pending invitations (${waiting.open + waiting.expired})`}
              triggerVariant="secondary"
              title="Put invited people on their teams?"
              description={`${waiting.open} ${waiting.open === 1 ? "person was" : "people were"} invited to an agency or client account and haven't accepted yet. This makes their accounts and puts them on their teams with the role they were invited with, so they can sign in without the link. Nobody is emailed.`}
              action={activateInvitationsAction}
              submitLabel="Put them on their teams"
            >
              {waiting.expired ? (
                <label className="flex items-start gap-2 text-sm text-ink">
                  <input type="checkbox" name="expired" value="yes" className="mt-0.5" />
                  Also {waiting.expired} {waiting.expired === 1 ? "person" : "people"} whose link is past its 7 days
                </label>
              ) : null}
            </FormDialog>
          ) : null}
          <FormDialog
            trigger="New agency"
            title="New agency"
            description="Creates the agency with its owner, who can sign in straight away. We email them how."
            action={createAgencyWithOwnerAction}
            submitLabel="Create agency"
          >
            <Field label="Agency name" name="name" required minLength={2} autoFocus />
            <Field
              label="URL name"
              hint="optional"
              name="slug"
              pattern="[a-z0-9][a-z0-9\-]{1,46}[a-z0-9]"
              title="3–48 lowercase letters, numbers or dashes"
            />
            <Field label="Owner's name" name="ownerName" maxLength={100} placeholder="Optional" />
            <Field label="Owner's email" name="ownerEmail" type="email" required />
            <InvitePhoneField label="Owner's phone" name="ownerPhone" help="They can sign in with a WhatsApp code sent to this number, or a code by email." />
          </FormDialog>
          </div>
        }
      />
      <Card className="mb-6">
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">{owner ? "Your open visits and support access" : "Your support access"}</p>
          <p className="text-xs text-muted">
            {owner
              ? "As the platform owner you can open any agency below. Each visit lasts 4 hours and is recorded in that agency's Activity under your name, with everything you change."
              : "Platform staff see an agency's data only while it has given you access (Agency → Support access). Agency names and plans stay visible here."}
          </p>
        </div>
        {grants.length === 0 ? (
          <p className="px-5 py-3 text-sm text-muted">{owner ? "No open visits right now." : "No agency has given you access right now."}</p>
        ) : (
          <ul className="divide-y divide-line">
            {grants.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
                <Link href={g.sub_account_id ? accountHome(g.sub_account_id) : `/agency/${g.agency_id}`} className="font-medium text-ink hover:underline">
                  {g.agency_name}
                  {g.sub_account_name ? ` · ${g.sub_account_name}` : " (whole agency)"}
                </Link>
                <span className="flex items-center gap-2 text-xs text-muted">
                  {g.kind === "owner_visit" ? <Badge tone="neutral">Owner visit</Badge> : null}
                  until {zoneTime(g.expires_at, DEFAULT_TIME_ZONE, SHORT_TIME)}
                  {g.reason && g.kind !== "owner_visit" ? ` · ${g.reason}` : ""}
                  {g.kind === "owner_visit" ? (
                    <ActionForm action={ownerCloseAction.bind(null, g.id)} successMessage="Visit ended.">
                      <SubmitButton variant="secondary" size="sm">End visit</SubmitButton>
                    </ActionForm>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {paused.length ? (
        <Card className="mb-6">
          <div className="border-b border-line px-5 py-3">
            <p className="text-sm font-semibold text-ink">Paused for a failed payment ({paused.length})</p>
            <p className="text-xs text-muted">Their plan renewal didn&apos;t go through, so their client accounts are closed until they pay. The owners were emailed the pay link.</p>
          </div>
          <ul className="divide-y divide-line">
            {paused.map((a) => (
              <li data-click-row="" key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
                <RowLink href={`/agency/${a.id}`} className="font-medium text-ink hover:underline">
                  {a.name}
                </RowLink>
                <span className="text-xs text-muted">
                  {planOf(a.plan).label} plan · since {zoneTime(a.billingPausedAt!, DEFAULT_TIME_ZONE, SHORT_TIME)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <div className="mb-6 grid grid-cols-3 gap-2 sm:gap-4">
        {[
          ["Agencies", totals.agencies],
          ["Client accounts", totals.clients],
          ["Agency members", totals.members],
        ].map(([label, value]) => (
          <Card key={label as string} className="p-3 sm:p-5">
            <p className="text-xs text-muted sm:text-sm">{label}</p>
            <p className="mt-1 text-xl font-semibold tracking-tight text-ink sm:text-2xl">{value}</p>
          </Card>
        ))}
      </div>
      <form method="get" className="mb-3 flex flex-wrap items-center gap-2" role="search">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search agencies by name or address"
          aria-label="Search agencies"
          className={`${inputClass} h-9 min-w-0 flex-1 sm:max-w-sm sm:flex-none`}
        />
        <button type="submit" className={buttonClass("secondary", "sm")}>
          Search
        </button>
        {q ? (
          <Link href="/admin" className="text-sm text-muted hover:text-ink">
            Clear
          </Link>
        ) : null}
        {q ? <span className="text-sm text-muted">{shown.length === 0 ? `No agencies match "${q}".` : `${shown.length} of ${agencies.length}`}</span> : null}
      </form>
      <div className={table.wrap}>
        <table className={`${table.table} ${table.stack}`}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Agency</th>
              <th className={table.th}>Plan</th>
              <th className={table.th}>Client accounts</th>
              <th className={table.th} title="People on the agency's own team. Plan & usage also counts client account users and pending invitations.">Agency team</th>
              <th className={table.th} title="Built-in (Amazon SES) emails sent this month, against the plan's allowance">Emails this month</th>
              <th className={table.th}>Notetaker</th>
              <th className={table.th}>AI agents</th>
              <th className={table.th}>Created</th>
              <th className={table.th}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <tr data-click-row="" key={a.id} className={table.row}>
                <td className={table.td} data-main="">
                  <div className="flex flex-wrap items-center gap-2">
                    <RowLink href={`/agency/${a.id}`} className="font-medium text-ink hover:underline">
                      {a.name}
                    </RowLink>
                    {a.billingPausedAt ? <Badge tone="danger">Payment failed</Badge> : null}
                    {owner && !openNow.has(a.id) ? (
                      <ActionForm action={ownerOpenAction.bind(null, a.id)}>
                        <SubmitButton variant="secondary" size="sm">Open</SubmitButton>
                      </ActionForm>
                    ) : null}
                  </div>
                  <div className="text-xs text-muted">{a.slug}</div>
                </td>
                <td className={table.td} data-label="Plan">
                  {/* A plan change is deliberate: it opens a small dialog instead of changing on the first pick. */}
                  <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Badge tone={a.plan === "free" ? "neutral" : "brand"}>{planOf(a.plan).label}</Badge>
                    <FormDialog
                      trigger="Change"
                      triggerVariant="ghost"
                      triggerSize="sm"
                      plusIcon={false}
                      triggerLabel={`Change plan for ${a.name}`}
                      title={`Change ${a.name}'s plan`}
                      description="Limits change straight away. This doesn't touch the agency's billing: change or cancel its subscription separately."
                      action={setAgencyPlanAction.bind(null, a.id)}
                      submitLabel="Change plan"
                    >
                      <SelectField label="Plan" name="plan" defaultValue={a.plan}>
                        {PLAN_KEYS.map((k) => (
                          <option key={k} value={k}>
                            {PLANS[k].label}
                          </option>
                        ))}
                      </SelectField>
                    </FormDialog>
                  </div>
                </td>
                <td className={table.td} data-label="Client accounts">
                  {owner ? (
                    <Link href={`/admin/agencies/${a.id}`} className="font-medium text-brand hover:underline" title="See and open its client accounts">
                      {a.subAccounts}
                    </Link>
                  ) : (
                    a.subAccounts
                  )}
                </td>
                <td className={table.td} data-label="Agency team">{a.members === 0 ? <Badge tone="warning">Owner not joined yet</Badge> : a.members}</td>
                <td className={`${table.td} tabular-nums`} data-label="Emails this month">
                  {(() => {
                    const sent = emailUse.get(a.id)?.sent ?? 0;
                    const allowance = planOf(a.plan).email;
                    return (
                      <span className={allowance !== null && sent >= allowance ? "text-danger" : undefined}>
                        {sent.toLocaleString("en-IN")}
                        <span className="text-muted"> / {allowance === null ? "∞" : allowance.toLocaleString("en-IN")}</span>
                      </span>
                    );
                  })()}
                </td>
                <td className={table.td} data-label="Notetaker">
                  <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Badge tone={notetaker.has(a.id) ? "success" : "neutral"}>{notetaker.has(a.id) ? "On" : "Off"}</Badge>
                    <ConfirmDialog
                      trigger={notetaker.has(a.id) ? "Turn off" : "Turn on"}
                      triggerLabel={`Turn the notetaker ${notetaker.has(a.id) ? "off" : "on"} for ${a.name}`}
                      danger={notetaker.has(a.id)}
                      title={`Turn the notetaker ${notetaker.has(a.id) ? "off" : "on"} for ${a.name}?`}
                      description={
                        notetaker.has(a.id)
                          ? "Recordings going on now stop, and planned ones are canceled, in all its accounts. Recordings already made stay."
                          : "Recording and transcribing Google Meet calls costs ASR money. The agency then picks which of its accounts can use it; all of them start off."
                      }
                      action={setNotetakerAgencyAction.bind(null, a.id, !notetaker.has(a.id))}
                      confirmLabel={notetaker.has(a.id) ? "Turn off" : "Turn on"}
                    />
                  </div>
                </td>
                <td className={table.td} data-label="AI agents">
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    {/* One dialog for both: this list holds every agency. */}
                    <Badge tone={AI_AGENT_PRODUCT_KEYS.some((p) => agents.get(a.id)?.[p]) ? "success" : "neutral"}>
                      {AI_AGENT_PRODUCT_KEYS.filter((p) => agents.get(a.id)?.[p]).map((p) => (p === "voice" ? "Voice" : "Assistant")).join(", ") || "Off"}
                    </Badge>
                    <FormDialog
                      trigger="Change"
                      triggerVariant="ghost"
                      triggerSize="sm"
                      triggerLabel={`AI agents for ${a.name}`}
                      title={`AI agents for ${a.name}`}
                      description="The agency connects its own AI provider, which bills it directly, and picks which of its accounts can use them; all accounts start off. Turning one off stops it in all its accounts; training, keys and history stay."
                      action={setAiAgentAgencyAction.bind(null, a.id)}
                      submitLabel="Save"
                    >
                      {AI_AGENT_PRODUCT_KEYS.map((p) => (
                        <label key={p} className="flex items-start gap-2 text-sm">
                          <input type="checkbox" name={p} defaultChecked={agents.get(a.id)?.[p] ?? false} className="mt-1" />
                          <span>
                            <span className="font-medium text-ink">{AI_AGENT_PRODUCTS[p].label}</span>
                            <span className="block text-muted">{AI_AGENT_PRODUCTS[p].about}</span>
                          </span>
                        </label>
                      ))}
                    </FormDialog>
                  </div>
                </td>
                <td className={`${table.td} text-muted`} data-label="Created">{formatDate(a.createdAt)}</td>
                <td className={`${table.td} text-right`} data-actions="">
                  <div className="flex justify-end gap-1">
                    <FormDialog
                      trigger="Edit"
                      triggerVariant="ghost"
                      triggerSize="sm"
                      plusIcon={false}
                      title={`Edit ${a.name}`}
                      description={`Its URL name (${a.slug}) stays the same.`}
                      action={updateAgencyAction.bind(null, a.id)}
                      submitLabel="Save"
                    >
                      <Field label="Agency name" name="name" defaultValue={a.name} required minLength={2} maxLength={100} />
                      <Field label="Logo URL" name="logoUrl" type="url" defaultValue={a.branding.logoUrl ?? ""} placeholder="https://…/logo.png" hint="optional, https://" />
                      <BrandColorField defaultValue={a.branding.primaryColor ?? ""} />
                    </FormDialog>
                    <ConfirmDialog
                      trigger="Delete"
                      triggerClassName="text-danger hover:text-danger"
                      title={`Delete ${a.name}?`}
                      description="Its people can't sign in, its client accounts are hidden, their pages and forms stop working and nothing more is sent. You can restore it here for 7 days; after that it's deleted for good with everything in it."
                      action={archiveAgencyAction.bind(null, a.id)}
                      confirmLabel="Delete agency"
                      typeToConfirm={a.name}
                    >
                      <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-ink">Deleting doesn&apos;t cancel the agency&apos;s plan billing: cancel its subscription separately.</p>
                    </ConfirmDialog>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {deleted.length ? (
        <Card className="mt-8">
          <div className="border-b border-line px-5 py-3">
            <p className="text-sm font-semibold text-ink">Deleted agencies</p>
            <p className="text-xs text-muted">Nobody can sign in to these. Restore one within 7 days; after that it&apos;s deleted for good.</p>
          </div>
          <ul className="divide-y divide-line">
            {deleted.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">
                    {a.name} <span className="text-xs font-normal text-muted">{a.slug}</span>
                  </p>
                  <p className="text-xs text-muted">
                    Deleted {formatDate(a.deletedAt!)} · removed for good on {formatDate(new Date(a.deletedAt!.getTime() + RESTORE_DAYS * 86_400_000))}
                  </p>
                </div>
                <ConfirmDialog
                  trigger="Restore"
                  triggerVariant="secondary"
                  danger={false}
                  title={`Restore ${a.name}?`}
                  description="Its people can sign in again and its client accounts come back (any deleted on their own stay deleted)."
                  action={restoreAgencyAction.bind(null, a.id)}
                  confirmLabel="Restore"
                />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </AppShell>
  );
}
