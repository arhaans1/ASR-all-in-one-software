import { DEFAULT_BRAND_COLOR, resolveBranding } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { BrandColorField } from "@/components/brand-color-field";
import { TopBar } from "@/components/top-bar";
import { Card, Field, PageHeader } from "@/components/ui";
import { requireAgency, requireUser } from "@/lib/session";
import { removeLogoAction, updateAgencySettingsAction, uploadLogoAction } from "./actions";

export default async function AgencySettingsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const user = await requireUser();
  const ctx = await requireAgency(agencyId);
  if (ctx.role === "staff") notFound();
  const brand = resolveBranding(ctx.agency.branding);
  const style = brand.primaryColor ? ({ "--brand": brand.primaryColor } as CSSProperties) : undefined;

  return (
    <div style={style}>
      <TopBar title={ctx.agency.name} logoUrl={brand.logoUrl} email={user.email} />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <Link href={`/agency/${agencyId}`} className="text-sm text-muted hover:text-ink">
          ← Back to agency
        </Link>
        <PageHeader
          title="Agency settings"
          subtitle="Your name, colour and logo appear to your team and on every client account's screens."
        />
        <div className="space-y-6">
          <Card>
            <h2 className="mb-4 font-semibold">Name and colour</h2>
            <ActionForm action={updateAgencySettingsAction.bind(null, agencyId)} className="space-y-4">
              <Field label="Agency name" name="name" defaultValue={ctx.agency.name} required minLength={2} maxLength={100} />
              <BrandColorField defaultValue={brand.primaryColor ?? DEFAULT_BRAND_COLOR} />
              <SubmitButton>Save</SubmitButton>
            </ActionForm>
          </Card>

          <Card>
            <h2 className="mb-1 font-semibold">Logo</h2>
            <p className="mb-4 text-sm text-muted">PNG, JPG or WebP, up to 1 MB. A wide logo on a transparent background works best.</p>
            <div className="mb-4 flex h-20 items-center justify-center rounded-md border border-dashed border-line bg-canvas">
              {brand.logoUrl ? (
                <img src={brand.logoUrl} alt={`${ctx.agency.name} logo`} className="max-h-14 max-w-[240px] object-contain" />
              ) : (
                <span className="text-sm text-muted">No logo yet</span>
              )}
            </div>
            <div className="flex flex-wrap items-start gap-3">
              <ActionForm action={uploadLogoAction.bind(null, agencyId)} className="flex flex-wrap items-center gap-2" resetOnSuccess>
                <input
                  type="file"
                  name="logo"
                  accept="image/png,image/jpeg,image/webp"
                  required
                  className="text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm"
                />
                <SubmitButton>Upload</SubmitButton>
              </ActionForm>
              {brand.logoUrl ? (
                <ActionForm action={removeLogoAction.bind(null, agencyId)}>
                  <SubmitButton variant="danger">Remove logo</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </Card>

          <Card>
            <h2 className="mb-1 font-semibold">Custom app domain</h2>
            <p className="text-sm text-muted">
              Coming soon: run the app on your own address (like app.youragency.com) with your own login page.
            </p>
          </Card>
        </div>
      </main>
    </div>
  );
}
