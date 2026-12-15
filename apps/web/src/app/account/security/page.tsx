import { KeyRound, Mail, MonitorSmartphone } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field } from "@/components/ui";
import { requireUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SectionHeader } from "../section-header";
import { changeEmailAction, changePasswordAction, signOutOtherDevicesAction } from "./actions";
import { Authenticators } from "./authenticators";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign-in & security" };

/** My profile → Sign-in & security: sign-in email, password, two-step sign-in (authenticator apps) and signing out other devices. */
export default async function SecurityPage() {
  const user = await requireUser();
  const viewingAs = !!user.imp;
  const supabase = await createSupabaseServerClient();
  const [{ data }, { data: auth }] = await Promise.all([supabase.auth.mfa.listFactors(), supabase.auth.getUser()]);
  // An email change started here and not confirmed yet (Supabase keeps it as new_email).
  const pendingEmail = !viewingAs ? (auth.user?.new_email ?? null) : null;
  const factors = (data?.totp ?? []).map((f) => ({ id: f.id, name: f.friendly_name || "Authenticator app", createdAt: f.created_at }));
  return (
    <>
      <SectionHeader title="Sign-in & security" description="Your password, two-step sign-in and the devices you're signed in on." />
      {viewingAs ? (
        <p className="mb-6 rounded-lg border border-warning/30 bg-warning/5 p-4 text-sm text-muted">You&apos;re viewing as someone else. Sign-in settings below are your own; they change theirs themselves.</p>
      ) : null}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card data-testid="email-card">
            <CardHeader
              title="Sign-in email"
              description={pendingEmail ? `Waiting for you to confirm ${pendingEmail}. Until then you sign in with ${user.email}.` : `You sign in with ${user.email ?? "no email yet"}. Only you can change it.`}
              actions={pendingEmail ? <Badge tone="warning">Waiting to confirm</Badge> : null}
            />
            <CardBody>
              <ActionForm action={changeEmailAction} resetOnSuccess className="flex flex-wrap items-end gap-3">
                <Field label="New email" name="email" type="email" autoComplete="email" required maxLength={320} className="min-w-64 flex-1" />
                <SubmitButton disabled={viewingAs}>
                  <Mail className="size-4" /> Change email
                </SubmitButton>
              </ActionForm>
              <p className="mt-3 text-xs text-muted">We email a confirmation link to the new address (and to your current one). Nothing changes until you confirm.</p>
            </CardBody>
          </Card>
          <Card data-testid="password-card">
            <CardHeader title="Password" description="Set one even if you sign in with Google or an email link, so you always have a way in." />
            <CardBody>
              <ActionForm action={changePasswordAction} resetOnSuccess className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="New password" name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={72} hint="at least 8 characters" />
                  <Field label="Type it again" name="confirm" type="password" autoComplete="new-password" required minLength={8} maxLength={72} />
                </div>
                <SubmitButton disabled={viewingAs}>
                  <KeyRound className="size-4" /> Save password
                </SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Two-step sign-in" description="After your password (or Google, or a sign-in link), enter a code from an app on your phone. Someone who learns your password still can't get in." actions={factors.length ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>} />
            <CardBody>
              <Authenticators factors={factors} />
            </CardBody>
          </Card>
          <Card data-testid="devices-card">
            <CardHeader title="Signed-in devices" description="Lost a phone or used a shared computer? Sign out everywhere except this browser." />
            <CardBody>
              <ActionForm action={signOutOtherDevicesAction}>
                <SubmitButton variant="secondary" disabled={viewingAs} confirm="Sign out on every other phone, computer and installed app? This browser stays signed in.">
                  <MonitorSmartphone className="size-4" /> Sign out other devices
                </SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        </div>
        <Card className="h-fit">
          <CardHeader title="Good to know" />
          <CardBody className="space-y-2 text-sm text-muted">
            <p>Add a second device for two-step sign-in (another phone, or a password manager) so losing one phone doesn&apos;t lock you out.</p>
            <p>Lost every device? Support can remove two-step sign-in from your account after checking it&apos;s you.</p>
            <p>Forgot your password? Use &quot;Forgot password&quot; on the sign-in page.</p>
            <p>AI apps you connected keep working after you sign out other devices: they use their own access. Disconnect them under Connected AI apps.</p>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
