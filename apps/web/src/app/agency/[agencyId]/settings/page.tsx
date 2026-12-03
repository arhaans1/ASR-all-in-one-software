import { DEFAULT_BRAND_COLOR, getMailboxChecker, onboardingSettings, resolveBranding } from "@asr/core";
import { Globe, ImageIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { BrandColorField } from "@/components/brand-color-field";
import { Badge, Card, CardBody, CardHeader, Field, Label, PageHeader, Select } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { removeLogoAction, saveMailboxCheckerAction, updateAgencySettingsAction, updateOnboardingSettingsAction, uploadLogoAction } from "./actions";

export const metadata = { title: "Agency settings" };

export default async function AgencySettingsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  if (ctx.role === "staff") notFound();
  const brand = resolveBranding(ctx.agency.branding);
  const canManageTeam = ctx.permissions.includes("team.manage");
  const checker = canManageTeam ? await asUser((tx) => getMailboxChecker(tx, agencyId)) : null;

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Settings"
        description="Your name, colour and logo appear to your team and on every client account's screens."
      />
      <div className="space-y-6">
        <Card>
          <CardHeader title="Brand" description="Name and colour used across the app." />
          <CardBody>
            <ActionForm action={updateAgencySettingsAction.bind(null, agencyId)} className="space-y-5">
              <Field label="Agency name" name="name" defaultValue={ctx.agency.name} required minLength={2} maxLength={100} />
              <BrandColorField defaultValue={brand.primaryColor ?? DEFAULT_BRAND_COLOR} />
              <div className="flex justify-end border-t border-line pt-4">
                <SubmitButton>Save changes</SubmitButton>
              </div>
            </ActionForm>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Client onboarding" description="Used in the steps your clients see on their project page." />
          <CardBody>
            <ActionForm action={updateOnboardingSettingsAction.bind(null, agencyId)} className="space-y-4">
              <Field label="Meta Business ID" name="metaBusinessId" inputMode="numeric" defaultValue={onboardingSettings(ctx.agency.branding).metaBusinessId ?? ""} hint="Clients add it as a partner to give you ad access" placeholder="e.g. 510878439923195" />
              <Field label="Welcome video" name="welcomeVideoUrl" type="url" defaultValue={onboardingSettings(ctx.agency.branding).welcomeVideoUrl ?? ""} hint="YouTube, Loom, Vimeo or Drive" placeholder="https://…" />
              <SubmitButton>Save</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>

        <Card>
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
                  <input
                    type="file"
                    name="logo"
                    aria-label="Logo file"
                    accept="image/png,image/jpeg,image/webp"
                    required
                    className="min-w-0 flex-1 text-sm text-muted file:mr-3 file:h-9 file:cursor-pointer file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:text-sm file:font-medium file:text-ink"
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
          </CardBody>
        </Card>

        {canManageTeam ? (
          <Card>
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
                <p className="text-xs text-muted">If the service is down or out of credits, submissions still go through with the free checks.</p>
                <SubmitButton>Save</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        ) : null}

        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <Globe className="size-4 text-muted" /> Custom app domain <Badge>Coming soon</Badge>
              </span>
            }
            description="Run the app on your own address (like app.youragency.com) with your own login page."
          />
        </Card>
      </div>
    </div>
  );
}
