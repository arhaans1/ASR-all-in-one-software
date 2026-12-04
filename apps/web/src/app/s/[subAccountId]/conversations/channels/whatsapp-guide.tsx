import { whatsappSetupChecks, type SetupCheck, type WhatsAppSetupStep } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { CheckCircle2, CircleDashed, CircleHelp, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { CopyLink } from "@/components/copy-link";
import { Badge, Card, CardBody, CardHeader } from "@/components/ui";

/**
 * The manual WhatsApp Cloud API setup (the client's own Meta app), step by step with direct links, and
 * live checks with Meta once a number is connected (docs/WHATSAPP.md).
 */

type Step = { title: string; checks: WhatsAppSetupStep[]; links: { label: string; href: string }[]; body: ReactNode };

const steps = (webhook: { url: string; token: string } | null): Step[] => [
  {
    title: "Have a Meta business portfolio",
    checks: ["business"],
    links: [{ label: "Meta Business Suite", href: "https://business.facebook.com/overview" }],
    body: <>Sign in with Facebook and create (or pick) the business portfolio for this brand. Verifying the business later lifts the messaging limits.</>,
  },
  {
    title: "Create a Business app and add WhatsApp",
    checks: ["app"],
    links: [{ label: "Create an app", href: "https://developers.facebook.com/apps/creation/" }],
    body: <>On developers.facebook.com, create an app of type <b>Business</b> connected to that portfolio, then add the <b>WhatsApp</b> product. Meta creates a WhatsApp Business Account for you.</>,
  },
  {
    title: "Add and verify your number, display name and payment method",
    checks: ["number", "payment"],
    links: [{ label: "WhatsApp Manager", href: "https://business.facebook.com/wa/manage/phone-numbers/" }],
    body: <>In WhatsApp Manager → Phone numbers, add the number (it can&apos;t be in use on the WhatsApp app at the same time), verify it by SMS or call, and set the display name (Meta reviews it). Add a payment method under Payment methods so you can message beyond free service conversations.</>,
  },
  {
    title: "Create a permanent token (system user)",
    checks: ["token"],
    links: [{ label: "System users", href: "https://business.facebook.com/settings/system-users" }],
    body: (
      <>
        Business Settings → Users → System users → Add (Admin). Then <b>Assign assets</b>: your app (full control) and your WhatsApp Business Account (full control). Click <b>Generate token</b>, pick your app, set it to never expire, and tick{" "}
        <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>.
      </>
    ),
  },
  {
    title: "Copy the app secret",
    checks: ["secret"],
    links: [{ label: "Your apps", href: "https://developers.facebook.com/apps/" }],
    body: <>Your app → App settings → Basic → App secret (Show). It lets us check that webhooks really come from Meta.</>,
  },
  {
    title: "Copy the phone number ID and WhatsApp Business Account ID",
    checks: ["ids"],
    links: [{ label: "Your apps", href: "https://developers.facebook.com/apps/" }],
    body: <>Your app → WhatsApp → API setup shows both IDs under the number. Then click <b>Connect WhatsApp</b> on the card above and paste the token, app secret and both IDs.</>,
  },
  {
    title: "Add the webhook",
    checks: ["webhook"],
    links: [{ label: "Your apps", href: "https://developers.facebook.com/apps/" }],
    body: webhook ? (
      <span className="block space-y-1.5">
        <span className="block">Your app → WhatsApp → Configuration → Webhook → Edit. Paste:</span>
        <span className="block text-xs text-muted">Callback URL</span>
        <CopyLink url={webhook.url} />
        <span className="block text-xs text-muted">Verify token</span>
        <CopyLink url={webhook.token} />
        <span className="block">Then under Webhook fields, subscribe to <code>messages</code> and <code>message_template_status_update</code>.</span>
      </span>
    ) : (
      <>After you connect, the callback URL and verify token show here. Paste them in your app → WhatsApp → Configuration → Webhook, then subscribe to <code>messages</code> and <code>message_template_status_update</code>.</>
    ),
  },
  {
    title: "Switch the app to Live",
    checks: ["live"],
    links: [{ label: "Your apps", href: "https://developers.facebook.com/apps/" }],
    body: <>App settings → Basic: add your Privacy policy URL (and category), save, then turn <b>App mode</b> to Live at the top. In Development mode, messages from real customers don&apos;t reach the webhook.</>,
  },
];

function stepStatus(checks: (SetupCheck | undefined)[]): SetupCheck["status"] | null {
  if (checks.some((c) => !c)) return null;
  if (checks.every((c) => c!.status === "done")) return "done";
  return checks.some((c) => c!.status === "todo") ? "todo" : "unknown";
}

const STATUS: Record<SetupCheck["status"], { label: string; tone: "success" | "warning" | "neutral"; icon: ReactNode }> = {
  done: { label: "Done", tone: "success", icon: <CheckCircle2 className="size-3" /> },
  todo: { label: "To do", tone: "warning", icon: <CircleDashed className="size-3" /> },
  unknown: { label: "Can't tell yet", tone: "neutral", icon: <CircleHelp className="size-3" /> },
};

export function WhatsAppGuideBody({ checks, webhook }: { checks: SetupCheck[] | null; webhook: { url: string; token: string } | null }) {
  const byStep = new Map((checks ?? []).map((c) => [c.step, c]));
  return (
    <ol className="space-y-4 text-sm">
      {steps(webhook).map((s, i) => {
        const results = s.checks.map((k) => byStep.get(k));
        const status = checks ? stepStatus(results) : null;
        return (
          <li key={s.title} className="flex gap-3">
            <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold text-ink">{i + 1}</span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-ink">{s.title}</p>
                {status ? (
                  <Badge tone={STATUS[status].tone}>
                    {STATUS[status].icon}
                    {STATUS[status].label}
                  </Badge>
                ) : null}
              </div>
              <p className="text-muted">{s.body}</p>
              {status && status !== "done" ? (
                <ul className="text-xs text-muted">
                  {results.map((r) => (r && r.status !== "done" ? <li key={r.step}>→ {r.detail}</li> : null))}
                </ul>
              ) : status === "done" ? (
                <p className="text-xs text-success">{results.map((r) => r!.detail).join(" · ")}</p>
              ) : null}
              <div className="flex flex-wrap gap-3">
                {s.links.map((l) => (
                  <a key={l.label} href={l.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
                    {l.label} <ExternalLink className="size-3" />
                  </a>
                ))}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Runs the live checks with Meta (server only; the saved token never leaves the server). */
export async function WhatsAppGuideLive({ subAccountId, webhook }: { subAccountId: string; webhook: { url: string; token: string } | null }) {
  const checks = await withService(getDatabase(), (tx) => whatsappSetupChecks(tx, subAccountId));
  return <WhatsAppGuideBody checks={checks} webhook={webhook} />;
}

export function WhatsAppGuideCard({ embedded, children }: { embedded: boolean; children: ReactNode }) {
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title={embedded ? "WhatsApp checks" : "WhatsApp (Cloud API) setup guide"}
        description={
          embedded
            ? "Connected with Facebook: ASR's Meta app handles the app, secret, webhook and Live mode. These are checked live with Meta."
            : "Setting up WhatsApp on your own Meta app, step by step. Once connected, each step is checked live with Meta."
        }
      />
      <CardBody>{children}</CardBody>
    </Card>
  );
}
