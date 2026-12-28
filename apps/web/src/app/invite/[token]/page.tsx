import { getInvitation, invitationSignInPhone, isInvitedEmail } from "@asr/core";
import { AlertCircle, Building2, MailCheck } from "lucide-react";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { InvitedPhoneNote } from "@/components/invited-phone-note";
import { moduleLabels, RoleBadge } from "@/components/team";
import { Badge, Card } from "@/components/ui";
import { accountHome } from "@/lib/account-home";
import { asUser, requireUser } from "@/lib/session";
import { acceptInvitationAction } from "./actions";

export const metadata = { title: "Invitation" };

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

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await requireUser(); // signed-out visitors are sent to /login?next=/invite/…
  const invite = /^[A-Za-z0-9_-]{20,100}$/.test(token) ? await asUser((tx) => getInvitation(tx, token)) : null;

  if (!invite) return <Problem title="Invitation not found">Check the link, or ask the person who invited you for a new one.</Problem>;
  // Already on the team (added at once, or accepted before): the old link just opens it.
  if (invite.status === "accepted" && isInvitedEmail(invite, user.email)) redirect(invite.subAccountId ? accountHome(invite.subAccountId) : `/agency/${invite.agencyId}`);
  if (invite.status !== "pending") return <Problem title="Invitation not valid">{STATUS_MESSAGE[invite.status]} Ask for a new link.</Problem>;

  const signInPhone = await asUser((tx) => invitationSignInPhone(tx, { kind: "team", token }));
  const emailMatches = user.email?.toLowerCase() === invite.email.toLowerCase();
  return (
    <Frame>
      <span className="flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand">
        {invite.subAccountName ? <MailCheck className="size-5" /> : <Building2 className="size-5" />}
      </span>
      <p className="mt-4 text-sm text-muted">{invite.invitedByName ?? "Someone"} invited you to join</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight text-ink">{invite.subAccountName ?? invite.agencyName}</h1>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
        <span>{invite.subAccountName ? invite.agencyName : "Agency team"}</span>
        {invite.roleName && invite.role !== "owner" ? <Badge tone="neutral">{invite.roleName}</Badge> : <RoleBadge role={invite.role} />}
      </div>
      {invite.role === "user" && invite.modules.length ? (
        <p className="mt-3 text-sm text-muted">You'll have access to: {moduleLabels(invite.modules).join(", ")}.</p>
      ) : null}

      {emailMatches ? (
        <ActionForm action={acceptInvitationAction.bind(null, token)} className="mt-8">
          {signInPhone ? <InvitedPhoneNote phone={signInPhone} /> : null}
          <SubmitButton className="w-full">Accept invitation</SubmitButton>
        </ActionForm>
      ) : (
        <div className="mt-8 rounded-lg border border-warning/30 bg-warning/10 p-4 text-sm text-ink">
          <p>
            This invitation is for <strong>{invite.email}</strong>, but you're signed in as <strong>{user.email}</strong>.
          </p>
          <form action="/auth/signout" method="post" className="mt-3">
            <input type="hidden" name="next" value={`/invite/${token}`} />
            <button className="font-medium text-brand hover:underline">Sign out and use {invite.email} →</button>
          </form>
        </div>
      )}
    </Frame>
  );
}
