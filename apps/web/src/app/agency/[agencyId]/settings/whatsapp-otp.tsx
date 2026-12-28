import { embeddedSignupConfig, getAgencyOtpSettings, whatsAppSignInEnabled, type AgencyOtpSettings, type OtpChannelChoice } from "@asr/core";
import { MessageCircle } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field, Label, Select } from "@/components/ui";
import { appUrl } from "@/lib/app-url";
import { asUser } from "@/lib/session";
import { requestAgency } from "@/lib/whatsapp-otp";
import { connectOtpManuallyAction, disconnectOtpAction, pickOtpChannelAction, refreshOtpAction, submitOtpTemplateAction } from "./whatsapp-otp-actions";
import { OtpEmbeddedSignup, OtpTest } from "./whatsapp-otp-client";

type Tone = "success" | "warning" | "danger" | "neutral";
const TEMPLATE: Record<string, { label: string; tone: Tone }> = {
  APPROVED: { label: "Approved", tone: "success" },
  PENDING: { label: "Pending review", tone: "warning" },
  REJECTED: { label: "Rejected", tone: "danger" },
  PAUSED: { label: "Paused by Meta", tone: "danger" },
  DISABLED: { label: "Disabled by Meta", tone: "danger" },
};
const CONNECTION: Record<AgencyOtpSettings["status"], { label: string; tone: Tone }> = {
  connected: { label: "Connected", tone: "success" },
  pending: { label: "Registration pending", tone: "warning" },
  unavailable: { label: "Not connected any more", tone: "danger" },
};
const NOT_USABLE: Record<string, string> = { coexistence: "also in the WhatsApp Business app", pending: "not registered yet", no_waba: "no WhatsApp Business Account ID" };

/**
 * Agency settings → WhatsApp OTP (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes"): the number sign-in
 * codes come from on the agency's own address and in its client accounts' member portals.
 */
export async function WhatsAppOtpCard({ agencyId }: { agencyId: string }) {
  // Platform staff without an open visit may not read it; the layout tells them so.
  const data = await asUser((tx) => getAgencyOtpSettings(tx, agencyId)).catch(() => null);
  if (!data) return null;
  const { sender, channels } = data;
  const platformOn = whatsAppSignInEnabled();
  const needsTemplate = !!sender && sender.status !== "unavailable" && sender.templateStatus !== "APPROVED" && sender.templateStatus !== "PENDING";
  return (
    <Card id="whatsapp-otp" data-testid="whatsapp-otp">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <MessageCircle className="size-4 text-muted" /> WhatsApp OTP{" "}
            {sender?.ready ? <Badge tone="success">Your number</Badge> : <Badge>{platformOn ? "Platform default" : "Off"}</Badge>}
          </span>
        }
        description="Send the 6-digit WhatsApp sign-in codes from your own WhatsApp Business number: on your own app domain, and in all your client accounts' community and course portals. WhatsApp bills them to your account."
      />
      <CardBody className="space-y-5">
        {sender ? <Connected agencyId={agencyId} sender={sender} needsTemplate={needsTemplate} platformOn={platformOn} /> : <p className="text-sm text-muted">{platformOn ? "Codes come from the platform's WhatsApp number now. Connect yours to send them under your own name." : "WhatsApp sign-in is off for the platform. Connect your number to turn it on for your people."}</p>}
        {sender ? (
          <details className="border-t border-line pt-5">
            <summary className="cursor-pointer text-sm font-medium text-ink">Use another number</summary>
            <div className="mt-4">
              <Connect agencyId={agencyId} channels={channels} replace />
            </div>
          </details>
        ) : (
          <Connect agencyId={agencyId} channels={channels} replace={false} />
        )}
      </CardBody>
    </Card>
  );
}

function Connected({ agencyId, sender, needsTemplate, platformOn }: { agencyId: string; sender: AgencyOtpSettings; needsTemplate: boolean; platformOn: boolean }) {
  const template = sender.templateStatus ? TEMPLATE[sender.templateStatus]! : { label: "Not submitted", tone: "neutral" as const };
  const connection = CONNECTION[sender.status];
  const fallback = platformOn ? "Until then, codes keep coming from the platform's number." : "Until then, no WhatsApp codes are sent.";
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted">Number</dt>
        <dd className="text-ink">
          <b className="font-medium">{sender.address ?? "Not known yet"}</b>
          {sender.verifiedName ? ` · ${sender.verifiedName}` : ""}
        </dd>
        <dt className="text-muted">From</dt>
        <dd className="text-ink">{sender.source === "channel" ? `${sender.accountName ?? "A client account"}'s WhatsApp channel` : sender.mode === "embedded" ? "Connected with Facebook" : "Connected with your own Meta app"}</dd>
        <dt className="text-muted">Connection</dt>
        <dd data-testid="otp-connection"><Badge tone={connection.tone}>{connection.label}</Badge></dd>
        <dt className="text-muted">Code template</dt>
        <dd data-testid="otp-template" className="flex flex-wrap items-center gap-2">
          <Badge tone={template.tone}>{template.label}</Badge>
          {sender.templateName ? <span className="font-mono text-xs text-muted">{sender.templateName} · {sender.templateLang}</span> : null}
        </dd>
      </dl>
      {sender.registrationError && sender.status === "pending" ? <p className="text-sm text-muted">{sender.registrationError}</p> : null}
      {sender.templateReason ? <p className="text-sm text-danger">Meta&apos;s reason: {sender.templateReason}</p> : null}
      {sender.lastError ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning">Last problem: {sender.lastError} {platformOn ? "The platform's number is used when yours can't send." : ""}</p> : null}
      {sender.status === "unavailable" ? <p className="text-sm text-muted">This client account&apos;s WhatsApp number changed or was disconnected. Pick or connect another one below. {fallback}</p> : null}
      {needsTemplate ? (
        <div className="rounded-lg border border-brand/30 bg-brand/5 p-4 text-sm">
          <p className="font-medium text-ink">{sender.templateStatus ? "Submit a new code template" : "Last step: submit the code template"}</p>
          <p className="mt-1 text-muted">WhatsApp only sends codes with a template Meta has approved. We submit the standard 6-digit one with a &quot;Copy code&quot; button for you; most are approved within minutes. {fallback}</p>
          <ActionForm action={submitOtpTemplateAction.bind(null, agencyId)} className="mt-3">
            <SubmitButton>Submit template to Meta</SubmitButton>
          </ActionForm>
        </div>
      ) : sender.templateStatus === "PENDING" ? (
        <p className="text-sm text-muted">Meta is reviewing the template. We check on our own too. {fallback}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {sender.status !== "unavailable" ? (
          <ActionForm action={refreshOtpAction.bind(null, agencyId)}>
            <SubmitButton variant="secondary" size="sm">Refresh status</SubmitButton>
          </ActionForm>
        ) : null}
        <ActionForm action={disconnectOtpAction.bind(null, agencyId)}>
          <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger" confirm={platformOn ? "Disconnect this number? Sign-in codes go from the platform's number again." : "Disconnect this number? Your people can't sign in with WhatsApp codes until you connect one again."}>
            Disconnect and use the platform default
          </SubmitButton>
        </ActionForm>
      </div>
      <OtpTest agencyId={agencyId} disabled={!sender.ready} />
    </div>
  );
}

async function Connect({ agencyId, channels, replace }: { agencyId: string; channels: OtpChannelChoice[]; replace: boolean }) {
  const es = embeddedSignupConfig();
  // Meta's window opens only on the platform's own address, not on an agency's.
  const elsewhere = es && (await requestAgency()) ? `${await appUrl()}/agency/${agencyId}/settings#whatsapp-otp` : null;
  return (
    <div className="space-y-5 text-sm">
      {es && !elsewhere ? <OtpEmbeddedSignup agencyId={agencyId} appId={es.appId} configId={es.configId} graphVersion={es.graphVersion} replace={replace} /> : null}
      {elsewhere ? (
        <p className="rounded-lg border border-line p-3 text-muted">
          To connect with Facebook, open these settings on <a href={elsewhere} className="text-brand hover:underline">the platform&apos;s address</a>: Facebook&apos;s window doesn&apos;t open on your own domain.
        </p>
      ) : null}
      {channels.length ? (
        <ActionForm action={pickOtpChannelAction.bind(null, agencyId)} className="space-y-2">
          <Label htmlFor="otp-channel">Use a client account&apos;s WhatsApp number</Label>
          <div className="flex flex-wrap gap-2">
            <Select id="otp-channel" name="channelId" defaultValue="" required className="min-w-0 flex-1 basis-60">
              <option value="" disabled>Pick a number</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id} disabled={!c.usable}>
                  {c.address} · {c.accountName}{c.reason ? ` (${NOT_USABLE[c.reason]})` : ""}
                </option>
              ))}
            </Select>
            <SubmitButton variant="secondary">Use this number</SubmitButton>
          </div>
          <p className="text-xs text-muted">Codes go out through that account&apos;s WhatsApp connection and are billed to it.</p>
        </ActionForm>
      ) : null}
      <details open={!es && !channels.length}>
        <summary className="cursor-pointer font-medium text-ink">Connect with your own Meta app&apos;s details</summary>
        <ActionForm action={connectOtpManuallyAction.bind(null, agencyId)} className="mt-3 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="WhatsApp Business Account ID" name="wabaId" inputMode="numeric" autoComplete="off" required maxLength={30} />
            <Field label="Phone number ID" name="phoneNumberId" inputMode="numeric" autoComplete="off" required maxLength={30} hint="Not the phone number itself" />
          </div>
          <Field label="Access token" name="accessToken" type="password" autoComplete="off" required maxLength={1000} hint="A permanent System User token. Stored encrypted and never shown again" />
          <p className="text-xs text-muted">In Meta: your app → WhatsApp → API Setup. The token needs whatsapp_business_messaging and whatsapp_business_management.</p>
          <SubmitButton variant="secondary">Connect number</SubmitButton>
        </ActionForm>
      </details>
    </div>
  );
}
