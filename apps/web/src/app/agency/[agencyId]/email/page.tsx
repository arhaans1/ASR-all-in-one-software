import { authEmailStatus, builtinEmailReady, listAgencySendingDomains, replyDomainsAvailable, sharedEmailDomain } from "@asr/core";
import { AlertTriangle } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { SendingDomainCard } from "@/components/sending-domain-card";
import { Badge, Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { addAgencyDomainAction, removeAgencyDomainAction, sendSignInTestAction, setAgencyDefaultDomainAction, setAgencyDomainRepliesAction, verifyAgencyDomainAction } from "./actions";

export const metadata = { title: "Email sending" };

export default async function AgencyEmailPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  if (ctx.role === "staff") notFound();
  const canEdit = ctx.permissions.includes("white_label.manage");
  const [domains, signIn] = await asUser((tx) => Promise.all([listAgencySendingDomains(tx, agencyId), authEmailStatus(tx, agencyId)]));
  const shared = domains.find((d) => d.isDefault && d.status === "verified");
  const sharedDomain = shared?.domain ?? sharedEmailDomain();
  const replies = replyDomainsAvailable();

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Email sending"
        description={`Client accounts without their own domain send built-in email from their alias on ${sharedDomain} (like smile-dental-1a2b3c@${sharedDomain}), with replies going to their own reply-to address.`}
        actions={<Badge tone={shared ? "success" : "neutral"}>{shared ? "Your domain" : "Platform domain"}</Badge>}
      />
      {!builtinEmailReady() ? (
        <div className="mb-6 flex gap-3 rounded-lg border border-warning/30 bg-warning/5 p-4 text-sm">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" />
          <p className="text-muted">The built-in email service is still being switched on. You can add and verify domains now.</p>
        </div>
      ) : null}

      <Card>
        <CardHeader
          title="Your sending domains"
          description="Verify a domain (a subdomain like mail.youragency.com is best) and use it for all your client accounts: their emails then carry your brand instead of the platform's. A client account that verifies its own domain always uses that instead. Per-account counts are under Plan & usage."
        />
        <CardBody className="space-y-6">
          {domains.length === 0 ? <p className="text-sm text-muted">No domains yet.</p> : null}
          {domains.map((d) => (
            <SendingDomainCard
              key={d.id}
              d={d}
              badges={d.isDefault ? <Badge tone="brand">{d.status === "verified" ? "Used by client accounts" : "Used once verified"}</Badge> : null}
              actions={
                canEdit ? (
                  <>
                    {d.status === "verified" && d.reply && d.reply.status !== "verified" ? (
                      <ActionForm action={verifyAgencyDomainAction.bind(null, agencyId, d.id)}>
                        <SubmitButton size="sm" variant="secondary">Verify replies</SubmitButton>
                      </ActionForm>
                    ) : null}
                    {d.status !== "verified" ? (
                      <ActionForm action={verifyAgencyDomainAction.bind(null, agencyId, d.id)}>
                        <SubmitButton size="sm" variant="secondary">Verify now</SubmitButton>
                      </ActionForm>
                    ) : d.isDefault ? (
                      <ActionForm action={setAgencyDefaultDomainAction.bind(null, agencyId, null)}>
                        <SubmitButton size="sm" variant="secondary">Stop using for clients</SubmitButton>
                      </ActionForm>
                    ) : (
                      <ActionForm action={setAgencyDefaultDomainAction.bind(null, agencyId, d.id)}>
                        <SubmitButton size="sm">Use for client accounts</SubmitButton>
                      </ActionForm>
                    )}
                    <ActionForm action={removeAgencyDomainAction.bind(null, agencyId, d.id)}>
                      <SubmitButton
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        confirm={d.isDefault ? `Remove ${d.domain}? Your client accounts send from the platform's shared domain again.` : `Remove ${d.domain}?`}
                      >
                        Remove
                      </SubmitButton>
                    </ActionForm>
                  </>
                ) : null
              }
              replyAction={
                !canEdit ? null : d.reply ? (
                  <ActionForm action={setAgencyDomainRepliesAction.bind(null, agencyId, d.id, false)}>
                    <SubmitButton size="sm" variant="ghost" confirm={`Stop receiving replies at ${d.reply.domain}? Replies go to the platform's reply address again.`}>
                      Turn off
                    </SubmitButton>
                  </ActionForm>
                ) : replies ? (
                  <ActionForm action={setAgencyDomainRepliesAction.bind(null, agencyId, d.id, true)}>
                    <SubmitButton size="sm" variant="secondary">Receive replies at reply.{d.domain}</SubmitButton>
                  </ActionForm>
                ) : null
              }
            />
          ))}
          {canEdit ? (
            <ActionForm action={addAgencyDomainAction.bind(null, agencyId)} className="flex items-end gap-2" resetOnSuccess>
              <Field label="Add a domain" name="domain" required placeholder="mail.youragency.com" className="flex-1" />
              <SubmitButton>Add domain</SubmitButton>
            </ActionForm>
          ) : (
            <p className="text-sm text-muted">Only the agency owner can add or change sending domains.</p>
          )}
        </CardBody>
      </Card>
      <Card className="mt-6">
        <CardHeader
          title="Sign-in emails"
          description="Sign-in links, codes, invitations and password resets for people in your team and client accounts carry your name and logo, come from noreply@ your default sending domain and open on your app domain once you're white label (your own app domain is active) and that sending domain is verified. Until then they're fully ASR Media Pro's."
        />
        <CardBody className="space-y-3 text-sm">
          {signIn ? (
            <>
              <p>
                <span className="text-muted">Look: </span>
                {signIn.branded && signIn.sesReady ? `${signIn.brand.name}${signIn.brand.logoUrl ? ", with your logo" : ""}` : signIn.look}
              </p>
              <p>
                <span className="text-muted">From: </span>
                {signIn.from}
              </p>
              <p>
                <span className="text-muted">Links open on: </span>
                {signIn.linkHost ?? "the platform's address"}
              </p>
              <p className="text-muted">{signIn.reason}</p>
              {!signIn.hookOn ? <p className="text-warning">Not switched on for the platform yet: sign-in emails still use the default sender.</p> : null}
              {canEdit ? (
                <ActionForm action={sendSignInTestAction.bind(null, agencyId)}>
                  <SubmitButton size="sm" variant="secondary">Send me a test</SubmitButton>
                </ActionForm>
              ) : null}
            </>
          ) : null}
        </CardBody>
      </Card>
      <p className="mt-4 text-sm text-muted">
        Sending volume, bounces and spam complaints per client account: <Link href={`/agency/${agencyId}/usage`} className="text-brand hover:underline">Plan &amp; usage</Link>.
      </p>
    </div>
  );
}
