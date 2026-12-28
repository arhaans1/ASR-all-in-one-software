import { KeyRound, MonitorSmartphone } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field } from "@/components/ui";
import { myLoginPhone } from "@asr/core";
import { asRealUser, requireUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appWhatsAppCodes } from "@/lib/whatsapp-otp";
import { SectionHeader } from "../section-header";
import { EmailChangeNote, SignInEmail } from "../sign-in-email";
import { changePasswordAction, signOutOtherDevicesAction } from "./actions";
import { Authenticators } from "./authenticators";
import { LoginPhone } from "./login-phone";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign-in & security" };

/** My profile → Sign-in & security: sign-in email, password, two-step sign-in (authenticator apps) and signing out other devices. */
export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ email?: string }> }) {
  const user = await requireUser();
  const viewingAs = !!user.imp;
  // Signing in with WhatsApp is shown only once a number can send its codes (docs/ARCHITECTURE.md "Sign-in codes").
  const whatsappOn = (await appWhatsAppCodes()).on;
  const supabase = await createSupabaseServerClient();
  const [{ data }, { data: auth }, { email: emailStep }, loginPhone] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.auth.getUser(),
    searchParams,
    whatsappOn ? asRealUser((tx) => myLoginPhone(tx)) : null,
  ]);
  // An email change started here and not confirmed yet (Supabase keeps it as new_email).
  const pendingEmail = !viewingAs ? (auth.user?.new_email ?? null) : null;
  const factors = (data?.totp ?? []).map((f) => ({ id: f.id, name: f.friendly_name || "Authenticator app", createdAt: f.created_at }));
  return (
    <>
      <SectionHeader title="Sign-in & security" description={`Your password, ${whatsappOn ? "WhatsApp sign-in, " : ""}two-step sign-in and the devices you're signed in on.`} />
      <EmailChangeNote step={emailStep} email={auth.user?.email ?? user.email ?? ""} />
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
              <SignInEmail email={auth.user?.email ?? user.email ?? ""} pendingEmail={pendingEmail} back="/account/security" viewingAs={viewingAs} />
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
          {whatsappOn ? (
          <Card data-testid="whatsapp-card">
            <CardHeader
              title="Sign in with WhatsApp"
              description={
                loginPhone
                  ? "On the sign-in page, choose WhatsApp and get a 6-digit code on this number instead of typing your password."
                  : "Add your WhatsApp number to sign in with a 6-digit code sent there. We check the number with a code first."
              }
              actions={loginPhone ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
            />
            <CardBody>
              <LoginPhone phone={loginPhone?.phone ?? null} viewingAs={viewingAs} />
            </CardBody>
          </Card>
          ) : null}
          <Card>
            <CardHeader title="Two-step sign-in" description="After you sign in (password, Google, a sign-in link or an email code), enter a code from an app on your phone. Someone who learns your password still can't get in." actions={factors.length ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>} />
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
            <p>Forgot your password? Use &quot;Forgot password&quot; on the sign-in page, or sign in with a code by email{whatsappOn ? " or WhatsApp" : ""}.</p>
            <p>AI apps you connected keep working after you sign out other devices: they use their own access. Disconnect them under Connected AI apps.</p>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
