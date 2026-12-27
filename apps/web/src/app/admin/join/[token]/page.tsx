import { getSuperAdminInvite, invitationSignInPhone, SUPER_ADMIN_TOKEN } from "@asr/core";
import { AlertCircle, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { InvitedPhoneNote } from "@/components/invited-phone-note";
import { Card } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { acceptSuperAdminInviteAction } from "../../actions";

export const metadata = { title: "Super admin invitation" };

const STATUS_MESSAGE = {
  accepted: "This invitation has already been used.",
  revoked: "This invitation was cancelled.",
  expired: "This invitation has expired.",
};

function Frame({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <Card className="w-full max-w-md p-8">{children}</Card>
    </main>
  );
}

function Problem({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Frame>
      <span className="flex size-11 items-center justify-center rounded-full bg-danger/10 text-danger">
        <AlertCircle className="size-5" />
      </span>
      <h1 className="mt-4 text-lg font-semibold text-ink">{title}</h1>
      <p className="mt-1 text-sm text-muted">{children}</p>
    </Frame>
  );
}

/** A super admin invitation (app.platform_invite_preview / app.accept_platform_invite). */
export default async function SuperAdminJoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await requireUser(); // signed-out visitors are sent to /login?next=/admin/join/…
  const invite = SUPER_ADMIN_TOKEN.test(token) ? await asUser((tx) => getSuperAdminInvite(tx, token)) : null;

  if (!invite) return <Problem title="Invitation not found">Check the link, or ask the super admin who invited you for a new one.</Problem>;
  if (invite.status !== "pending") return <Problem title="Invitation not valid">{STATUS_MESSAGE[invite.status]} Ask for a new link.</Problem>;

  const signInPhone = await asUser((tx) => invitationSignInPhone(tx, { kind: "super_admin", token }));
  const emailMatches = user.email?.toLowerCase() === invite.email.toLowerCase();
  return (
    <Frame>
      <span className="flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand">
        <ShieldCheck className="size-5" />
      </span>
      <p className="mt-4 text-sm text-muted">{invite.invitedBy ?? "A super admin"} invited you to be a</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight text-ink">Super admin of ASR All-in-One</h1>
      <p className="mt-3 text-sm text-muted">You&apos;ll manage every agency, the support team, plans and the platform&apos;s settings.</p>

      {emailMatches ? (
        <ActionForm action={acceptSuperAdminInviteAction.bind(null, token)} className="mt-8">
          {signInPhone ? <InvitedPhoneNote phone={signInPhone} /> : null}
          <SubmitButton className="w-full">Accept invitation</SubmitButton>
        </ActionForm>
      ) : (
        <div className="mt-8 rounded-lg border border-warning/30 bg-warning/10 p-4 text-sm text-ink">
          <p>
            This invitation is for <strong>{invite.email}</strong>, but you&apos;re signed in as <strong>{user.email}</strong>.
          </p>
          <form action="/auth/signout" method="post" className="mt-3">
            <input type="hidden" name="next" value={`/admin/join/${token}`} />
            <button className="font-medium text-brand hover:underline">Sign out and use {invite.email} →</button>
          </form>
        </div>
      )}
    </Frame>
  );
}
