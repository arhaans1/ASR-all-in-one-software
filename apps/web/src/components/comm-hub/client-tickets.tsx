"use client";

import {
  COMM_TICKET_STATUSES,
  TICKET_PRIORITY_LABEL,
  TICKET_STATUS_LABEL,
  ticketLabel,
  ticketMessageHref,
  type CommTicketCard,
} from "@asr/core/comm-cards-client";
import { MessageSquareText, Ticket } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, ButtonLink, Card, EmptyState } from "@/components/ui";
import { setCommTicketStatusAction } from "./card-actions";

const PRIORITY_TONE = { low: "neutral", medium: "neutral", high: "warning", urgent: "danger" } as const;

/**
 * A client's tickets from the chat (docs/COMM-HUB.md "Tickets"), in the Client Hub's Tickets tab: number, status (the
 * team changes it here too), priority, assignee, board, and a link straight to the chat message.
 */
export function ClientTickets({ agencyId, subAccountId, tickets, people, chatHref }: { agencyId: string; subAccountId: string; tickets: CommTicketCard[]; people: Record<string, string | null>; chatHref: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!tickets.length) {
    return (
      <div data-testid="comm-client-tickets">
        <EmptyState icon={Ticket} title="No tickets yet" className="py-10" action={<ButtonLink href={chatHref} variant="secondary" size="sm">Open the chat</ButtonLink>}>
          In the chat, open a client message&apos;s ⋯ menu and choose Turn into Ticket. The client&apos;s tickets show here.
        </EmptyState>
      </div>
    );
  }
  return (
    <Card className="p-4 sm:p-5" data-testid="comm-client-tickets">
      <div className="mb-3 flex items-center gap-2">
        <Ticket className="size-4 text-brand" />
        <h3 className="text-base font-semibold text-ink">Tickets</h3>
        <span className="text-sm text-muted">{tickets.length}</span>
      </div>
      {error ? <p role="alert" className="mb-2 text-sm text-danger">{error}</p> : null}
      <ul className="divide-y divide-line" aria-busy={pending}>
        {tickets.map((t) => (
          <li key={t.id} className="flex min-w-0 flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:gap-3">
            <div className="min-w-0 flex-1">
              <p className="min-w-0 text-sm break-words text-ink">
                <span className="mr-1.5 font-mono font-semibold">{ticketLabel(t.number)}</span>
                {t.title}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {(t.assigneeId && people[t.assigneeId]) || "Unassigned"} · {t.projectName ?? "My board"}
                {!t.showToClient ? " · team only" : ""}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Badge tone={PRIORITY_TONE[t.priority]}>{TICKET_PRIORITY_LABEL[t.priority]}</Badge>
              <select
                aria-label={`Status of ${ticketLabel(t.number)}`}
                value={t.status}
                disabled={pending}
                onChange={(e) => {
                  const status = e.target.value;
                  start(async () => {
                    const r = await setCommTicketStatusAction(t.id, status);
                    setError(r.ok ? null : r.error);
                    router.refresh();
                  });
                }}
                className="rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink"
              >
                {COMM_TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABEL[s]}</option>)}
              </select>
              {t.messageId ? (
                <Link href={ticketMessageHref(agencyId, subAccountId, t)} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
                  <MessageSquareText className="size-4" /> View chat message
                </Link>
              ) : (
                <span className="text-xs text-subtle">Message deleted</span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
