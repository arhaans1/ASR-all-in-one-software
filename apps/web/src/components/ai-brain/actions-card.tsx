import type { AiAgentAction } from "@asr/core/ai-brain-client";
import { Badge, Card, CardBody, CardHeader } from "@/components/ui";

const PRODUCT = { voice: "Call", assistant: "Assistant", autopilot: "Auto-reply" } as const;
const when = (iso: string, timeZone: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone });

/** What the agents did, newest first. Written by the server; nobody can change it. */
export function AgentActionsCard({ actions, showAccount, timeZone = "Asia/Kolkata" }: { actions: AiAgentAction[]; showAccount: boolean; timeZone?: string }) {
  return (
    <Card id="actions">
      <CardHeader title="Actions taken" description="Everything it did, newest first." />
      <CardBody>
        {actions.length ? (
          <ul className="divide-y divide-line">
            {actions.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2 text-sm">
                <div className="min-w-0">
                  <p className="break-words text-ink">
                    {a.summary || a.tool.replaceAll("_", " ")} {a.ok ? null : <Badge tone="danger">Didn&apos;t work</Badge>}
                  </p>
                  {a.error ? <p className="break-words text-xs text-danger">{a.error}</p> : null}
                  <p className="text-xs text-muted">{[PRODUCT[a.product], showAccount ? a.account : null, a.person].filter(Boolean).join(" · ")}</p>
                </div>
                <time dateTime={a.createdAt} className="shrink-0 text-xs text-muted">
                  {when(a.createdAt, timeZone)}
                </time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Nothing yet.</p>
        )}
      </CardBody>
    </Card>
  );
}
