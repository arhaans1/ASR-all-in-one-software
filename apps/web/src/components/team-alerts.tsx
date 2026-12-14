"use client";

import { TriangleAlert, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useState, useTransition } from "react";
import { dismissTeamAlertAction } from "@/app/s/[subAccountId]/alerts-actions";

export type TeamAlert = { id: string; kind?: string; title: string; body: string; link: string | null };

/** The signed-in person's unread alerts for this account (e.g. a WhatsApp number was unlinked), above every page. */
export function TeamAlerts({ subAccountId, alerts }: { subAccountId: string; alerts: TeamAlert[] }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [, start] = useTransition();
  const shown = alerts.filter((a) => !hidden.includes(a.id));
  if (!shown.length) return null;
  return (
    <div className="mb-6 space-y-2">
      {shown.map((a) => (
        <div key={a.id} role="alert" className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{a.title}</p>
            <p className="mt-0.5 text-muted">{a.body}</p>
            {a.link ? (
              <Link href={a.link} className="mt-1 inline-block font-medium text-brand hover:underline">
                {a.kind === "note_mention"
                  ? "Open the note"
                  : a.kind?.startsWith("doc_")
                    ? "Open the comment"
                    : a.kind?.startsWith("social_")
                      ? "Open the post"
                      : a.kind === "intake_submitted" || a.kind === "onboarding_complete"
                        ? "See their responses"
                        : "Reconnect"}
              </Link>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink"
            onClick={() => {
              setHidden((h) => [...h, a.id]);
              start(async () => {
                await dismissTeamAlertAction(subAccountId, a.id);
              });
            }}
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
