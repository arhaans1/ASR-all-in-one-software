import { getMyProfile, getWorkspaces, hasArchivedAccess } from "@asr/core";
import { ArrowUpRight, Building2, Inbox, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { homeSections } from "@/components/shell/home-sections";
import { Card, CardBody, EmptyState, Field, PageHeader } from "@/components/ui";
import { agencySignupAllowed, asUser, isSuperAdmin, requireUser } from "@/lib/session";
import { createAgencyAction } from "./actions";
import { appMetadata } from "@/lib/pwa";

export const metadata = appMetadata;

function Tile({ href, title, subtitle, icon }: { href: string; title: string; subtitle: string; icon: "agency" | "client" }) {
  return (
    <Link href={href} className="group flex items-center gap-4 rounded-xl border border-line bg-surface p-4 shadow-xs transition hover:border-line-strong hover:shadow-sm">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-soft font-semibold text-brand">
        {icon === "agency" ? <Building2 className="size-5" /> : title.slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">{title}</span>
        <span className="block truncate text-xs text-muted">{subtitle}</span>
      </span>
      <ArrowUpRight className="size-4 shrink-0 text-subtle transition group-hover:text-ink" />
    </Link>
  );
}

/** Workspace chooser: the agencies and client accounts this user can open. */
export default async function HomePage() {
  const user = await requireUser();
  const [ws, superAdmin, profile] = await Promise.all([
    asUser((tx) => getWorkspaces(tx, user.sub)),
    isSuperAdmin(),
    asUser((tx) => getMyProfile(tx, user.sub)),
  ]);
  const hasAnything = ws.agencies.length > 0 || ws.subAccounts.length > 0;
  // Everything they belonged to was deleted (archived): say so instead of offering to set up an agency.
  const closed = !hasAnything && !superAdmin && (await asUser((tx) => hasArchivedAccess(tx, user.sub)));
  const firstName = (profile?.fullName ?? "").split(" ")[0];

  return (
    <AppShell sections={homeSections(superAdmin)} current={{ name: "ASR All-in-One", subtitle: "All workspaces" }}>
      <PageHeader
        title={firstName ? `Welcome back, ${firstName}` : "Welcome"}
        description={hasAnything ? "Pick up where you left off." : undefined}
      />

      {superAdmin ? (
        <Link href="/admin" className="mb-8 flex items-center gap-4 rounded-xl border border-warning/30 bg-warning/5 p-4 transition hover:bg-warning/10">
          <span className="flex size-10 items-center justify-center rounded-lg bg-warning/15 text-warning">
            <ShieldCheck className="size-5" />
          </span>
          <span className="flex-1">
            <span className="block font-medium text-ink">Super admin</span>
            <span className="block text-sm text-muted">See every agency on the platform and create new ones.</span>
          </span>
          <ArrowUpRight className="size-4 text-subtle" />
        </Link>
      ) : null}

      {ws.agencies.length > 0 ? (
        <section className="mb-8">
          <h2 className="mb-3 text-sm font-semibold text-ink">Agencies</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {ws.agencies.map((a) => (
              <Tile key={a.id} href={`/agency/${a.id}`} title={a.name} subtitle={a.role === "owner" ? "Owner" : a.role === "support" ? `Support visit · ends ${a.visitEndsAt?.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "Admin"} icon="agency" />
            ))}
          </div>
        </section>
      ) : null}

      {ws.subAccounts.length > 0 ? (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-ink">Client accounts</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {ws.subAccounts.map((s) => (
              <Tile key={s.id} href={`/s/${s.id}`} title={s.name} subtitle={s.agencyName} icon="client" />
            ))}
          </div>
        </section>
      ) : null}

      {closed ? (
        <EmptyState icon={Inbox} title="This account was closed">
          The agency or client account you used to sign in to was deleted, so there&apos;s nothing to open right now. If that&apos;s a mistake, ask your agency (or
          platform support) to restore it within 30 days.
        </EmptyState>
      ) : !hasAnything && !superAdmin ? (
        agencySignupAllowed() ? (
          <Card className="max-w-md">
            <CardBody>
              <h2 className="font-semibold text-ink">Set up your agency</h2>
              <p className="mt-1 mb-4 text-sm text-muted">You'll add your client businesses as client accounts next.</p>
              <ActionForm action={createAgencyAction} className="space-y-4">
                <Field label="Agency name" name="name" placeholder="ASR Media Pro" required minLength={2} />
                <Field
                  label="URL name"
                  hint="optional"
                  name="slug"
                  placeholder="asr-media-pro"
                  pattern="[a-z0-9][a-z0-9\-]{1,46}[a-z0-9]"
                  title="3–48 lowercase letters, numbers or dashes"
                />
                <SubmitButton className="w-full">Create agency</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        ) : (
          <EmptyState icon={Inbox} title="You're not in any workspace yet">
            Ask your agency to invite <strong className="text-ink">{user.email}</strong>, then open the invitation link they send you.
          </EmptyState>
        )
      ) : null}
    </AppShell>
  );
}
