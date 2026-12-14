import type { SupportMessage, SupportThread } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { customerReplyAction, customerSolveAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, PageHeader } from "@/components/ui";
import { CustomerReplyForm, StatusBadge, TicketMessages, threadPlace } from "./tickets";

/** One ticket, as the customer sees it: the conversation, a reply box and "Mark as solved". */
export function CustomerTicket({ thread, messages, base }: { thread: SupportThread; messages: SupportMessage[]; base: string }) {
  const path = `${base}/${thread.id}`;
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={base} className="text-muted hover:underline">
          ← Support tickets
        </Link>
      </nav>
      <PageHeader
        title={thread.subject}
        description={`#${thread.number} · ${threadPlace(thread)}${thread.requesterName ? ` · from ${thread.requesterName}` : ""}`}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={thread.status} viewer="customer" />
            {thread.status !== "solved" ? (
              <ActionForm action={customerSolveAction.bind(null, thread.id, path)}>
                <SubmitButton variant="secondary">Mark as solved</SubmitButton>
              </ActionForm>
            ) : null}
          </div>
        }
      />
      <div className="max-w-3xl space-y-4">
        <TicketMessages thread={thread} messages={messages} viewer="customer" helpBase={base.replace(/\/tickets$/, "")} />
        <Card className="p-4">
          <CustomerReplyForm action={customerReplyAction.bind(null, thread.id, path)} />
          {thread.status === "solved" ? <p className="mt-2 text-xs text-muted">Replying opens the ticket again.</p> : null}
        </Card>
      </div>
    </>
  );
}
