import { getInvitation } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { moduleLabels, roleLabel } from "@/components/team";
import { Card } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { acceptInvitationAction } from "./actions";

const STATUS_MESSAGE = {
  accepted: "This invitation has already been used.",
  revoked: "This invitation was cancelled.",
  expired: "This invitation has expired.",
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await requireUser(); // signed-out visitors are sent to /login?next=/invite/…
  const invite = /^[A-Za-z0-9_-]{20,100}$/.test(token) ? await asUser((tx) => getInvitation(tx, token)) : null;
  const emailMatches = invite && user.email?.toLowerCase() === invite.email.toLowerCase();

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
      <Card>
        {!invite ? (
          <>
            <h1 className="mb-2 text-lg font-semibold">Invitation not found</h1>
            <p className="text-sm text-muted">Check the link, or ask the person who invited you for a new one.</p>
          </>
        ) : invite.status !== "pending" ? (
          <>
            <h1 className="mb-2 text-lg font-semibold">Invitation not valid</h1>
            <p className="text-sm text-muted">{STATUS_MESSAGE[invite.status]} Ask for a new link.</p>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">{invite.invitedByName ?? "Someone"} invited you to join</p>
            <h1 className="mt-1 text-xl font-semibold">{invite.subAccountName ?? invite.agencyName}</h1>
            <p className="mt-1 text-sm text-muted">
              {invite.subAccountName ? `${invite.agencyName} · ` : "Agency team · "}
              {roleLabel(invite.role)}
              {invite.role === "user" && invite.modules.length ? ` (${moduleLabels(invite.modules).join(", ")})` : ""}
            </p>
            {emailMatches ? (
              <ActionForm action={acceptInvitationAction.bind(null, token)} className="mt-6">
                <SubmitButton className="w-full">Accept invitation</SubmitButton>
              </ActionForm>
            ) : (
              <div className="mt-6 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
                <p>
                  This invitation is for <strong>{invite.email}</strong>, but you're signed in as{" "}
                  <strong>{user.email}</strong>.
                </p>
                <form action="/auth/signout" method="post" className="mt-2">
                  <input type="hidden" name="next" value={`/invite/${token}`} />
                  <button className="underline">Sign out and use {invite.email}</button>
                </form>
              </div>
            )}
          </>
        )}
      </Card>
    </main>
  );
}
