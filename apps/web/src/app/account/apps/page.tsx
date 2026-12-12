import { isTimeZone, listMyOAuthApps } from "@asr/core";
import { Bot } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { Card, CardBody, CardHeader, EmptyState } from "@/components/ui";
import { appUrl } from "@/lib/app-url";
import { asUser, getShellData, requireUser } from "@/lib/session";
import { SectionHeader } from "../section-header";
import { disconnectAppAction } from "./actions";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

export const metadata = { title: "Connected AI apps" };

// The server runs in UTC: show the person's own time zone (My profile → Profile), else India time.
const dateFormat = (timeZone: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone });

export default async function ConnectedAppsPage() {
  await requireUser();
  const [apps, { prefs }] = await Promise.all([asUser((tx) => listMyOAuthApps(tx)), getShellData()]);
  const DATE = dateFormat(typeof prefs.timeZone === "string" && isTimeZone(prefs.timeZone) ? prefs.timeZone : DEFAULT_TIME_ZONE);
  const origin = await appUrl();
  return (
    <>
      <SectionHeader title="Connected AI apps" description="AI assistants you've allowed to work here as you. They can do only what your role allows." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-3">
          {apps.length === 0 ? (
            <EmptyState icon={Bot} title="No AI apps connected">Add the connector URL in Claude, ChatGPT or Grok and sign in when it asks.</EmptyState>
          ) : (
            apps.map((a) => (
              <Card key={a.id}>
                <CardBody className="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <div>
                    <p className="font-medium text-ink">{a.client_name}</p>
                    <p className="text-xs text-muted">Connected {DATE.format(new Date(a.created_at))}{a.last_used_at ? ` · last used ${DATE.format(new Date(a.last_used_at))}` : ""}</p>
                  </div>
                  <ActionForm action={disconnectAppAction.bind(null, a.id)}>
                    <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect<span className="sr-only"> {a.client_name}</span></SubmitButton>
                  </ActionForm>
                </CardBody>
              </Card>
            ))
          )}
        </div>
        <Card className="h-fit">
          <CardHeader title="Connect an AI app" />
          <CardBody className="space-y-3 text-sm">
            <p className="text-muted">Connector URL (MCP):</p>
            <CopyLink url={`${origin}/api/mcp`} />
            <ul className="list-disc space-y-1 pl-5 text-muted">
              <li><b className="text-ink">Claude</b>: Settings → Connectors → Add custom connector → paste the URL → Connect.</li>
              <li><b className="text-ink">ChatGPT</b>: Settings → Apps &amp; Connectors → Advanced → Developer mode → Create → paste the URL, authentication OAuth.</li>
              <li><b className="text-ink">Grok</b>: add a custom connector (remote MCP) with the URL.</li>
            </ul>
            <p className="text-xs text-muted">You&apos;ll be asked to sign in here and approve. Disconnect any time on this page.</p>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
