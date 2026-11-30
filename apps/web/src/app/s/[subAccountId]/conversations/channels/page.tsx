import { canManage, listChannels } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { connectEmailAction, connectWhatsAppAction, disconnectChannelAction } from "../actions";

export const metadata = { title: "Channels" };

export default async function ChannelsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "conversations");
  if (!canManage(ctx.level)) notFound();
  const channels = await asUser((tx) => listChannels(tx, subAccountId));
  const email = channels.find((c) => c.kind === "email");
  const wa = channels.find((c) => c.kind === "whatsapp");
  const origin = await requestOrigin();

  return (
    <>
      <Link href={`/s/${subAccountId}/conversations`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Conversations
      </Link>
      <PageHeader title="Channels" description="Messages go out from your own accounts, so sending costs (if any) are billed to you by your provider, not by us." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Email"
            description={email ? `Sending as ${email.displayName ? `${email.displayName} <${email.address}>` : email.address}` : "Send from your own mailbox or sending service over SMTP (Gmail, Zoho, Outlook, Amazon SES, Brevo…)."}
            actions={email ? <Badge tone={email.lastError ? "warning" : "success"}>{email.lastError ? "Needs attention" : "Connected"}</Badge> : null}
          />
          <CardBody className="space-y-3 text-sm">
            {email?.lastError ? <p className="text-danger">Last problem: {email.lastError}</p> : null}
            <p className="text-muted">Replies go to your mailbox. Gmail and Zoho need an “app password”, not your normal password.</p>
            <div className="flex flex-wrap gap-2">
              <FormDialog trigger={email ? "Replace" : "Connect email"} triggerVariant={email ? "secondary" : "primary"} title="Connect email (SMTP)" description="We sign in to check the details before saving. The password is stored encrypted." action={connectEmailAction.bind(null, subAccountId)} submitLabel="Check and save">
                <Field label="From address" name="address" type="email" required placeholder="hello@yourclinic.in" />
                <Field label="From name" name="displayName" hint="optional" placeholder="Smile Dental" />
                <div className="grid grid-cols-[1fr_100px] gap-3">
                  <Field label="SMTP server" name="host" required placeholder="smtp.gmail.com" />
                  <Field label="Port" name="port" type="number" defaultValue={465} required />
                </div>
                <Field label="Username" name="user" required autoComplete="off" />
                <Field label="Password / app password" name="password" type="password" required autoComplete="off" />
              </FormDialog>
              {email ? (
                <ActionForm action={disconnectChannelAction.bind(null, subAccountId, "email")}>
                  <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="WhatsApp"
            description={wa ? `Number ${wa.address}` : "The official WhatsApp Business (Cloud) API on your own Meta account. Meta bills conversations to you."}
            actions={wa ? <Badge tone={wa.lastError ? "warning" : "success"}>{wa.lastError ? "Needs attention" : "Connected"}</Badge> : null}
          />
          <CardBody className="space-y-3 text-sm">
            {wa?.lastError ? <p className="text-danger">Last problem: {wa.lastError}</p> : null}
            {wa ? (
              <div className="space-y-2 rounded-lg bg-surface-muted p-3">
                <p className="font-medium text-ink">Finish in Meta → WhatsApp → Configuration → Webhook:</p>
                <p className="text-xs text-muted">Callback URL</p>
                <CopyLink url={`${origin}/api/channels/whatsapp/${wa.id}`} />
                <p className="text-xs text-muted">Verify token</p>
                <CopyLink url={wa.verifyToken ?? ""} />
                <p className="text-xs text-muted">Then subscribe to the “messages” field.</p>
              </div>
            ) : (
              <p className="text-muted">You need a Meta app with WhatsApp added, a phone number, a permanent (system user) access token and the app secret.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <FormDialog trigger={wa ? "Replace" : "Connect WhatsApp"} triggerVariant={wa ? "secondary" : "primary"} title="Connect WhatsApp" description="We check the number with Meta before saving. Secrets are stored encrypted." action={connectWhatsAppAction.bind(null, subAccountId)} submitLabel="Check and save">
                <Field label="Phone number ID" name="phoneNumberId" required inputMode="numeric" placeholder="From WhatsApp → API setup" autoComplete="off" />
                <Field label="Permanent access token" name="accessToken" type="password" required autoComplete="off" />
                <Field label="App secret" name="appSecret" type="password" required autoComplete="off" hint="App settings → Basic" />
              </FormDialog>
              {wa ? (
                <ActionForm action={disconnectChannelAction.bind(null, subAccountId, "whatsapp")}>
                  <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
