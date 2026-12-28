import { hasArchivedAccess, homeLevel, landingPath } from "@asr/core";
import { Inbox } from "lucide-react";
import { redirect } from "next/navigation";
import { joinInvitedTeams } from "@/lib/login-codes";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { Card, CardBody, EmptyState, Field, PageHeader } from "@/components/ui";
import { agencySignupAllowed, asUser, getShellData } from "@/lib/session";
import { createAgencyAction } from "./actions";
import { appViewport } from "@/lib/pwa";
import { homeAppMetadata } from "@/lib/app-brand";

export const generateMetadata = homeAppMetadata;
export const viewport = appViewport;

/**
 * Where everyone lands after signing in, by level (docs/HIERARCHY.md "Where people land"), like GoHighLevel: the
 * super admin area, their agency's dashboard, or their client account. Several agencies or accounts: the chooser at
 * /workspaces. Nothing yet: set up an agency (or wait for an invitation) right here.
 */
export default async function HomePage() {
  const { user, workspaces, superAdmin, profile } = await getShellData();
  const landing = landingPath(workspaces, superAdmin);
  if (landing) redirect(landing);
  if (homeLevel(workspaces, superAdmin) !== "none") redirect("/workspaces");

  // Signed in another way (e.g. a session from before their invitation): put them on the team they were invited to.
  if (!user.imp && (await joinInvitedTeams(user.email))) redirect("/");

  // Everything they belonged to was deleted (archived): say so instead of offering to set up an agency.
  const closed = await asUser((tx) => hasArchivedAccess(tx, user.sub));
  const firstName = (profile?.fullName ?? "").split(" ")[0];

  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Your account" }}>
      <PageHeader title={firstName ? `Welcome, ${firstName}` : "Welcome"} />
      {closed ? (
        <EmptyState icon={Inbox} title="This account was closed">
          The agency or client account you used to sign in to was deleted, so there&apos;s nothing to open right now. If that&apos;s a mistake, ask your agency (or
          platform support) to restore it within 7 days.
        </EmptyState>
      ) : agencySignupAllowed() ? (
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
          Ask your agency to add <strong className="text-ink">{user.email}</strong> to their team, then open this page again.
        </EmptyState>
      )}
    </AppShell>
  );
}
