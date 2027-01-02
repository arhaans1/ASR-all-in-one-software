import { agencyAppDomain, canSeeAgencySection, DEFAULT_BRAND_COLOR, getAgencyAlertEmails, getAiLeadCheckAccounts, getLeadCheckAccounts, getMailboxChecker, getNotetakerAccess, getPhoneChecker, listMenuLinks, listSubAccounts, MENU_LINK_LIMIT, onboardingSettings, resolveBranding, vercelDomainsConfigured } from "@asr/core";
import { ArrowDown, ArrowUp, ExternalLink, Globe, ImageIcon, Link2, Pencil, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { EmailLogoPreview } from "@/components/email-logo-preview";
import { BrandColorField } from "@/components/brand-color-field";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, Card, CardBody, CardHeader, Field, FileDropzone, Label, PageHeader, Select, SettingsLayout, Textarea } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import {
  checkAppDomainAction,
  deleteMenuLinkAction,
  moveMenuLinkAction,
  removeAppDomainAction,
  removeDarkLogoAction,
  removeLogoAction,
  saveMailboxCheckerAction,
  saveMenuLinkAction,
  savePhoneCheckerAction,
  setAppDomainAction,
  updateAgencySettingsAction,
  updateOnboardingSettingsAction,
  uploadDarkLogoAction,
  uploadLogoAction,
} from "./actions";
import { AlertEmailsCard } from "./alert-emails";
import { AiLeadCheckCard } from "./ai-lead-check-card";
import { LeadCheckAccountsCard } from "./lead-check-accounts";
import { MenuLinkFields } from "./menu-link-fields";
import { NotetakerCard } from "./notetaker-card";
import { PhoneTest } from "./phone-test";
import { WhatsAppOtpCard } from "./whatsapp-otp";

export const metadata = { title: "Agency settings" };

export default async function AgencySettingsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencySection(agencyId, ["settings", "whatsapp_otp", "ai_lead_check"]);
  // By their own permissions, as the database checks it (RLS): a support visit without them would read "not turned on".
  const canAiCheck = ctx.permissions.includes("ai_settings.manage") || ctx.permissions.includes("team.manage");
  const [notetaker, aiLeadCheck] = await asUser((tx) => Promise.all([getNotetakerAccess(tx, agencyId), canAiCheck ? getAiLeadCheckAccounts(tx, agencyId) : null]));
  // Agency admins open this page for the WhatsApp OTP, notetaker and AI answer check cards only; the rest is the owners'.
  if (!canSeeAgencySection(ctx, "settings")) {
    const team = canSeeAgencySection(ctx, "whatsapp_otp");
    return (
      <div className="max-w-5xl space-y-6">
        <PageHeader
          title="Agency settings"
          description={`${team ? "The WhatsApp number your sign-in codes come from, and who can use the meeting notetaker and the AI answer check." : "Which subaccounts can use the AI answer check on their forms."} Agency owners change the other settings.`}
        />
        {team ? <WhatsAppOtpCard agencyId={agencyId} /> : null}
        {team ? <NotetakerCard agencyId={agencyId} data={notetaker} /> : null}
        {aiLeadCheck ? <AiLeadCheckCard agencyId={agencyId} data={aiLeadCheck} /> : null}
      </div>
    );
  }
  const brand = resolveBranding(ctx.agency.branding);
  const canManageTeam = ctx.permissions.includes("team.manage");
  const canEditLinks = ctx.permissions.includes("white_label.manage");
  const [checker, menuLinks, accounts, alertEmails, phoneChecker, leadChecks] = await asUser((tx) =>
    Promise.all([canManageTeam ? getMailboxChecker(tx, agencyId) : null, listMenuLinks(tx, agencyId), listSubAccounts(tx, agencyId), getAgencyAlertEmails(tx, agencyId), canManageTeam ? getPhoneChecker(tx, agencyId) : null, canManageTeam ? getLeadCheckAccounts(tx, agencyId) : null]),
  );
  const clientAccounts = accounts.filter((a) => a.kind === "client").map((a) => ({ id: a.id, name: a.name }));
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const appDomain = agencyAppDomain(ctx.agency.branding);
  const automatic = vercelDomainsConfigured();

  const sections = [
    { id: "brand", label: "Brand" },
    { id: "logo", label: "Logo" },
    { id: "app-domain", label: "App domain" },
    { id: "whatsapp-otp", label: "WhatsApp OTP" },
    { id: "notetaker", label: "Meeting notetaker" },
    { id: "menu-links", label: "Menu links" },
    { id: "onboarding", label: "Client onboarding" },
    { id: "alert-emails", label: "Alert emails" },
    { id: "notifications", label: "Client notifications" },
    ...(canManageTeam ? [{ id: "email-checking", label: "Email checking" }, { id: "phone-checking", label: "Phone verification" }, { id: "lead-check-accounts", label: "Paid checks by subaccount" }] : []),
    ...(aiLeadCheck ? [{ id: "ai-lead-check", label: "AI answer check" }] : []),
  ];

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Agency settings"
        description="Your name, colour and logo appear to your team and on every client account's screens."
        actions={<ButtonLink href={`/agency/${agencyId}/chat/webhooks`} variant="secondary">Team Chat Webhooks</ButtonLink>}
      />
      <SettingsLayout sections={sections}>
        <Card id="brand">
          <CardHeader title="Brand" description="Name and colour used across the app." />
          <CardBody>
            <ActionForm action={updateAgencySettingsAction.bind(null, agencyId)} className="space-y-5" guardUnsaved>
              <Field label="Agency name" name="name" defaultValue={ctx.agency.name} required minLength={2} maxLength={100} />
              <BrandColorField defaultValue={brand.primaryColor ?? DEFAULT_BRAND_COLOR} />
              <div className="flex justify-end border-t border-line pt-4">
                <SubmitButton>Save changes</SubmitButton>
              </div>
            </ActionForm>
          </CardBody>
        </Card>

        <Card id="logo">
          <CardHeader title="Logo" description="PNG, JPG or WebP, up to 1 MB. A square or wide logo on a transparent background works best." />
          <CardBody>
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              <div className="flex h-24 w-full items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface-muted/50 sm:w-48">
                {brand.logoUrl ? (
                  <img src={brand.logoUrl} alt={`${ctx.agency.name} logo`} className="max-h-16 max-w-[160px] object-contain" />
                ) : (
                  <ImageIcon className="size-6 text-subtle" />
                )}
              </div>
              <div className="flex flex-1 flex-col gap-3">
                <ActionForm action={uploadLogoAction.bind(null, agencyId)} className="flex flex-wrap items-center gap-2" resetOnSuccess>
                  <FileDropzone
                    name="logo"
                    accept="image/png,image/jpeg,image/webp"
                    maxBytes={1024 * 1024}
                    required
                    label="Choose your logo or drag it here"
                    inputLabel="Logo file"
                    hint="PNG, JPG or WebP, up to 1 MB"
                    className="min-w-0 flex-1 basis-64"
                  />
                  <SubmitButton>Upload</SubmitButton>
                </ActionForm>
                {brand.logoUrl ? (
                  <ActionForm action={removeLogoAction.bind(null, agencyId)}>
                    <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger">
                      Remove logo
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
            </div>
            <div className="mt-6 flex flex-col gap-5 border-t border-line pt-5 sm:flex-row sm:items-center">
              <div className="flex h-24 w-full items-center justify-center rounded-xl border border-dashed border-line-strong bg-neutral-900 sm:w-48">
                {brand.logoUrlDark ? <img src={brand.logoUrlDark} alt={`${ctx.agency.name} dark-mode logo`} className="max-h-16 max-w-[160px] object-contain" /> : <span className="px-3 text-center text-xs text-neutral-400">Dark-mode logo (optional)</span>}
              </div>
              <div className="flex flex-1 flex-col gap-3">
                <p className="text-sm text-muted">
                  Optional: a version of your logo for dark backgrounds (light text). Mail apps in dark mode (like Apple Mail) show it in emails instead of the automatic copy.
                </p>
                <ActionForm action={uploadDarkLogoAction.bind(null, agencyId)} className="flex flex-wrap items-center gap-2" resetOnSuccess>
                  <FileDropzone name="logo" accept="image/png,image/jpeg,image/webp" maxBytes={1024 * 1024} required label="Choose the dark-mode logo or drag it here" inputLabel="Dark-mode logo image" hint="PNG, JPG or WebP, up to 1 MB" className="min-w-0 flex-1 basis-64" />
                  <SubmitButton variant="secondary">Upload dark-mode logo</SubmitButton>
                </ActionForm>
                {brand.logoUrlDark ? (
                  <ActionForm action={removeDarkLogoAction.bind(null, agencyId)}>
                    <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger">Remove dark-mode logo</SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
            </div>
            <EmailLogoPreview logoUrl={brand.logoUrl} logoUrlDark={brand.logoUrlDark} name={ctx.agency.name} />
          </CardBody>
        </Card>

        <Card id="app-domain">
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <Globe className="size-4 text-muted" /> Custom app domain
                {appDomain ? <Badge tone={appDomain.status === "active" ? "success" : appDomain.status === "error" ? "danger" : "warning"}>{appDomain.status === "active" ? "Live" : appDomain.status === "error" ? "Problem" : "Waiting for DNS"}</Badge> : null}
              </span>
            }
            description="Run the app on your own address (like app.youragency.com): your team and clients sign in on a page with your name, logo and colour, and invitations link there."
          />
          <CardBody className="space-y-4">
            <ActionForm action={setAppDomainAction.bind(null, agencyId)} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1">
                <Field label="Domain" name="hostname" defaultValue={appDomain?.hostname ?? ""} placeholder="app.youragency.com" required />
              </div>
              <SubmitButton>{appDomain ? "Change" : "Connect"}</SubmitButton>
            </ActionForm>
            {appDomain ? (
              <>
                {appDomain.detail ? <p className="text-sm text-muted">{appDomain.detail}</p> : null}
                {appDomain.status !== "active" ? (
                  <div className="overflow-x-auto rounded-lg border border-line">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-surface-muted/50 text-xs text-muted">
                        <tr><th className="px-3 py-2 font-medium">Type</th><th className="px-3 py-2 font-medium">Name</th><th className="px-3 py-2 font-medium">Value</th></tr>
                      </thead>
                      <tbody>
                        {appDomain.records.map((r) => (
                          <tr key={`${r.type}${r.name}${r.value}`} className="border-t border-line">
                            <td className="px-3 py-2 font-mono text-xs">{r.type}</td>
                            <td className="px-3 py-2 font-mono text-xs">{r.name}</td>
                            <td className="px-3 py-2 font-mono text-xs break-all">{r.value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                <p className="text-xs text-muted">
                  {automatic
                    ? "Add the record at your domain registrar, then check. HTTPS is set up automatically once DNS is in place (changes can take up to an hour)."
                    : "Add the record at your domain registrar and ask ASR to add the domain on the hosting side; HTTPS follows automatically."}{" "}
                  Signing in with an email link or Google on your domain also needs ASR to allow it once; email and password work straight away.
                </p>
                <div className="flex gap-2">
                  <ActionForm action={checkAppDomainAction.bind(null, agencyId)}>
                    <SubmitButton variant="secondary" size="sm">Check now</SubmitButton>
                  </ActionForm>
                  <ActionForm action={removeAppDomainAction.bind(null, agencyId)}>
                    <SubmitButton variant="ghost" size="sm" confirm={`Remove ${appDomain.hostname}? Your team and clients sign in on the usual address again, and links to this one stop working.`}>
                      Remove
                    </SubmitButton>
                  </ActionForm>
                </div>
              </>
            ) : null}
          </CardBody>
        </Card>

        <WhatsAppOtpCard agencyId={agencyId} />

        <NotetakerCard agencyId={agencyId} data={notetaker} />

        <Card id="menu-links">
          <CardHeader
            title={<span className="flex items-center gap-2"><Link2 className="size-4 text-muted" /> Menu links</span>}
            description="Add links to your client accounts' menus: a report, your help desk, a booking page. They show under Links, for everyone in those accounts."
          />
          <CardBody className="space-y-3">
            {menuLinks.length ? (
              <ul className="divide-y divide-line rounded-lg border border-line" data-menu-links="">
                {menuLinks.map((l, i) => (
                  <li key={l.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-sm font-medium text-ink">
                        {l.label}
                        <Badge>{l.openIn === "embed" ? "Inside the app" : "New tab"}</Badge>
                      </div>
                      <div className="truncate font-mono text-xs text-muted">{l.url}</div>
                      <div className="text-xs text-muted">
                        {l.subAccountIds ? l.subAccountIds.map((id) => accountName.get(id) ?? "Removed account").join(", ") : "All client accounts"}
                      </div>
                    </div>
                    {l.url.includes("{{") ? null : (
                      <a href={l.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${l.label}`} className="p-1 text-muted hover:text-ink">
                        <ExternalLink className="size-4" />
                      </a>
                    )}
                    {canEditLinks ? (
                      <div className="flex items-center gap-0.5">
                        <ActionForm action={moveMenuLinkAction.bind(null, agencyId, l.id, "up")}>
                          <SubmitButton variant="ghost" size="sm" aria-label={`Move ${l.label} up`} className={i === 0 ? "invisible" : ""}><ArrowUp /></SubmitButton>
                        </ActionForm>
                        <ActionForm action={moveMenuLinkAction.bind(null, agencyId, l.id, "down")}>
                          <SubmitButton variant="ghost" size="sm" aria-label={`Move ${l.label} down`} className={i === menuLinks.length - 1 ? "invisible" : ""}><ArrowDown /></SubmitButton>
                        </ActionForm>
                        <FormDialog
                          trigger={<Pencil className="size-4" />}
                          triggerVariant="ghost"
                          triggerSize="sm"
                          triggerLabel={`Edit ${l.label}`}
                          title="Edit menu link"
                          action={saveMenuLinkAction.bind(null, agencyId, l.id)}
                          submitLabel="Save"
                        >
                          <MenuLinkFields idPrefix={`ml-${l.id}`} initial={l} accounts={clientAccounts} />
                        </FormDialog>
                        <ActionForm action={deleteMenuLinkAction.bind(null, agencyId, l.id)}>
                          <SubmitButton variant="ghost" size="sm" aria-label={`Remove ${l.label}`} confirm={`Remove "${l.label}" from your client accounts' menus?`}><Trash2 /></SubmitButton>
                        </ActionForm>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">No menu links yet.</p>
            )}
            {canEditLinks && menuLinks.length < MENU_LINK_LIMIT ? (
              <FormDialog trigger="Add link" triggerSize="sm" title="Add a menu link" action={saveMenuLinkAction.bind(null, agencyId, null)} submitLabel="Add link">
                <MenuLinkFields idPrefix="ml-new" accounts={clientAccounts} />
              </FormDialog>
            ) : null}
          </CardBody>
        </Card>

        <Card id="onboarding">
          <CardHeader title="Client onboarding" description="Used in the steps your clients see on their project page." />
          <CardBody>
            <ActionForm action={updateOnboardingSettingsAction.bind(null, agencyId)} className="space-y-4">
              <Field label="Meta Business ID" name="metaBusinessId" inputMode="numeric" defaultValue={onboardingSettings(ctx.agency.branding).metaBusinessId ?? ""} hint="Clients add it as a partner to give you ad access" placeholder="e.g. 510878439923195" />
              <Field label="Welcome video" name="welcomeVideoUrl" type="url" defaultValue={onboardingSettings(ctx.agency.branding).welcomeVideoUrl ?? ""} hint="YouTube, Loom, Vimeo or Drive" placeholder="https://…" />
              <Field label="Meta access video" name="metaVideoUrl" type="url" defaultValue={onboardingSettings(ctx.agency.branding).metaVideoUrl ?? ""} hint="Optional: how to add you as a partner, shown on the client's Meta step" placeholder="https://…" />
              <div>
                <Label htmlFor="f-metaInstructions" hint="Optional: anything extra clients should know (shown on their Meta step)">
                  Meta access instructions
                </Label>
                <Textarea id="f-metaInstructions" name="metaInstructions" rows={3} maxLength={1000} defaultValue={onboardingSettings(ctx.agency.branding).metaInstructions ?? ""} />
              </div>
              <SubmitButton>Save</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>

        <AlertEmailsCard agencyId={agencyId} settings={alertEmails} canEdit={ctx.permissions.includes("billing.manage")} />

        <Card id="notifications">
          <CardHeader
            title="Client notifications"
            description="What each client account's team is notified about to begin with. The account can change it for its own team, and every person can choose for themselves."
            actions={<ButtonLink href={`/agency/${agencyId}/settings/notifications`} variant="secondary" size="sm">Set defaults</ButtonLink>}
          />
        </Card>

        {canManageTeam ? (
          <Card id="email-checking">
            <CardHeader
              title={
                <span className="flex items-center gap-2">
                  Email checking on forms <Badge>Optional</Badge>
                </span>
              }
              description="Forms with lead validation already block typos, throwaway addresses and domains that can't receive mail, for free. A paid checker also asks whether the mailbox itself exists. Each check is billed to your own ZeroBounce or NeverBounce account."
            />
            <CardBody>
              <ActionForm action={saveMailboxCheckerAction.bind(null, agencyId)} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="mc-provider">Service</Label>
                    <Select id="mc-provider" name="provider" defaultValue={checker?.provider ?? "zerobounce"}>
                      <option value="zerobounce">ZeroBounce</option>
                      <option value="neverbounce">NeverBounce</option>
                    </Select>
                  </div>
                  <Field
                    label="API key"
                    name="apiKey"
                    type="password"
                    autoComplete="off"
                    placeholder={checker?.keyHint ? `Saved, ending ${checker.keyHint}` : "Paste your API key"}
                    hint={checker ? "Leave empty to keep the saved key" : undefined}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" name="enabled" defaultChecked={checker?.enabled ?? false} /> Check mailboxes when forms are submitted
                </label>
                <p className="text-xs text-muted">Only for the subaccounts you choose under <a href="#lead-check-accounts" className="text-brand hover:underline">Paid checks by subaccount</a>.</p>
                <p className="text-xs text-muted">If the service is down or out of credits, submissions still go through with the free checks.</p>
                <SubmitButton>Save</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        ) : null}

        {canManageTeam ? (
          <Card id="phone-checking">
            <CardHeader
              title={
                <span className="flex items-center gap-2">
                  Phone verification (Twilio Lookup v2) <Badge>Optional</Badge>
                </span>
              }
              description="Forms with lead validation already refuse mistyped and junk numbers, for free. Twilio also says what kind of line a number is, so virtual and burner numbers can be turned away. Each lookup is billed to your own Twilio account."
            />
            <CardBody className="space-y-5">
              <ActionForm action={savePhoneCheckerAction.bind(null, agencyId)} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Twilio Account SID"
                    name="accountSid"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={phoneChecker ? `Saved, ending ${phoneChecker.sidHint}` : "AC…"}
                    hint={phoneChecker ? "Leave empty to keep the saved one" : undefined}
                  />
                  <Field
                    label="Twilio Auth Token"
                    name="authToken"
                    type="password"
                    autoComplete="off"
                    placeholder={phoneChecker ? `Saved, ending ${phoneChecker.tokenHint}` : "Paste your Auth Token"}
                    hint={phoneChecker ? "Leave empty to keep the saved one" : undefined}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" name="enabled" defaultChecked={phoneChecker?.enabled ?? false} /> Check phone numbers when forms are submitted
                </label>
                <p className="text-xs text-muted">Only for the subaccounts you choose under <a href="#lead-check-accounts" className="text-brand hover:underline">Paid checks by subaccount</a>.</p>
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-sm font-medium text-ink">Which numbers to block</legend>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" name="blockNonFixedVoip" defaultChecked={phoneChecker?.blockNonFixedVoip ?? true} /> Block virtual / burner VoIP numbers
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" name="blockFixedVoip" defaultChecked={phoneChecker?.blockFixedVoip ?? false} /> Block fixed VoIP numbers
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" name="blockLandline" defaultChecked={phoneChecker?.blockLandline ?? false} /> Block landlines
                  </label>
                </fieldset>
                <p className="text-xs text-muted">
                  Toll-free, premium-rate, pager and voicemail numbers are always blocked. If Twilio is down, out of credit or can&apos;t tell the line type, submissions still go through with the free checks.
                </p>
                <SubmitButton>Save</SubmitButton>
              </ActionForm>
              {phoneChecker ? <PhoneTest agencyId={agencyId} /> : null}
            </CardBody>
          </Card>
        ) : null}

        {leadChecks ? <LeadCheckAccountsCard agencyId={agencyId} data={leadChecks} /> : null}
        {aiLeadCheck ? <AiLeadCheckCard agencyId={agencyId} data={aiLeadCheck} /> : null}
      </SettingsLayout>
    </div>
  );
}
