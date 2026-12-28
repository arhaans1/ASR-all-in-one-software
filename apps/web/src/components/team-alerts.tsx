"use client";

import { MessageCircle, TriangleAlert, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { alertKey, alertsServerState, alertsState, hideAlert, readAlerts, resumeAlertReads, subscribeAlerts } from "@/lib/team-alerts-store";

export type TeamAlert = { id: string; kind?: string; title: string; body: string; link: string | null; at?: number };

const aboutOnboarding = (a: TeamAlert) => a.kind === "intake_submitted" || a.kind === "onboarding_complete";

/**
 * The signed-in person's unread alerts for this account (e.g. a WhatsApp number was unlinked), above every page, and
 * contacts' new messages for them (docs/PUSH.md "Who gets a contact's messages"), except in Conversations itself.
 */
export function TeamAlerts({ subAccountId, alerts }: { subAccountId: string; alerts: TeamAlert[] }) {
  const { hidden, failed } = useSyncExternalStore(subscribeAlerts, alertsState, alertsServerState);
  // A dismissal the last page couldn't confirm (reloaded straight after the click) is finished here.
  const keys = alerts.map(alertKey).join(",");
  useEffect(() => resumeAlertReads(subAccountId, keys.split(",")), [subAccountId, keys]);
  const inConversations = usePathname().startsWith(`/s/${subAccountId}/conversations`);
  const open = alerts.filter((a) => !hidden.has(alertKey(a)));
  const shown = open.filter((a) => a.kind !== "conversation_message");
  const messages = inConversations ? [] : open.filter((a) => a.kind === "conversation_message");
  if (!shown.length && !messages.length) return null;
  const dismiss = (a: TeamAlert) => void readAlerts(subAccountId, [alertKey(a)]);
  return (
    <div className="mb-6 space-y-2">
      {shown.map((a) => (
        <div key={a.id} role="alert" className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{a.title}</p>
            <p className="mt-0.5 text-muted">{a.body}</p>
            {a.link ? (
              <Link href={a.link} onClick={aboutOnboarding(a) ? () => dismiss(a) : undefined} className="mt-1 inline-block font-medium text-brand hover:underline">
                {a.kind === "note_mention"
                  ? "Open the note"
                  : a.kind?.startsWith("doc_")
                    ? "Open the comment"
                    : a.kind?.startsWith("social_")
                      ? "Open the post"
                      : aboutOnboarding(a)
                        ? "See their responses"
                        : "Reconnect"}
              </Link>
            ) : null}
            {failed.has(alertKey(a)) ? <p className="mt-1 text-danger">{failed.get(alertKey(a))}</p> : null}
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink"
            onClick={() => dismiss(a)}
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
      {messages.length ? (
        <ul aria-label="New messages" className="divide-y divide-line rounded-xl border border-line bg-surface text-sm text-ink">
          {messages.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-4 py-2.5">
              <MessageCircle className="size-4 shrink-0 text-brand" aria-hidden />
              <Link href={a.link ?? `/s/${subAccountId}/conversations`} onClick={() => hideAlert(alertKey(a))} className="min-w-0 flex-1 hover:underline">
                <span className="block truncate font-medium">{a.title}</span>
                <span className="block truncate text-muted">{a.body}</span>
                {failed.has(alertKey(a)) ? <span className="block text-danger">{failed.get(alertKey(a))}</span> : null}
              </Link>
              <button type="button" aria-label="Dismiss" className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink" onClick={() => dismiss(a)}>
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
