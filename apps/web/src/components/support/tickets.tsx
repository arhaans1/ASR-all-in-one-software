import {
  customerUnread,
  staffUnread,
  SUPPORT_CUSTOMER_STATUS_LABELS,
  SUPPORT_STATUS_LABELS,
  type SupportMessage,
  type SupportStatus,
  type SupportThread,
} from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, Checkbox, EmptyState, Field, Label, SelectField, Textarea, cn, table } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

/** Support tickets (docs/SUPPORT.md): the pieces shared by the customer pages and the staff inbox. */
export type Viewer = "customer" | "staff";

const when = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium", timeStyle: "short" });
export const formatWhen = (d: Date) => when.format(d);

const TONES: Record<SupportStatus, "neutral" | "brand" | "success" | "warning"> = { bot: "neutral", open: "warning", pending: "brand", solved: "success" };
const CUSTOMER_TONES: Record<SupportStatus, "neutral" | "brand" | "success" | "warning"> = { bot: "neutral", open: "neutral", pending: "brand", solved: "success" };

export function StatusBadge({ status, viewer }: { status: SupportStatus; viewer: Viewer }) {
  return viewer === "staff" ? <Badge tone={TONES[status]}>{SUPPORT_STATUS_LABELS[status]}</Badge> : <Badge tone={CUSTOMER_TONES[status]}>{SUPPORT_CUSTOMER_STATUS_LABELS[status]}</Badge>;
}

/** Where a thread is from: "Agency › Client account". */
export const threadPlace = (t: Pick<SupportThread, "agencyName" | "subAccountName">) => [t.agencyName, t.subAccountName].filter(Boolean).join(" › ");

export function TicketList({ threads, base, viewer, showPlace, empty }: { threads: SupportThread[]; base: string; viewer: Viewer; showPlace?: boolean; empty: ReactNode }) {
  if (!threads.length) return <>{empty}</>;
  return (
    <div className={table.wrap}>
      <table className={table.table}>
        <thead className={table.head}>
          <tr>
            <th className={table.th}>Ticket</th>
            {showPlace ? <th className={table.th}>From</th> : null}
            <th className={table.th}>Status</th>
            {viewer === "staff" ? <th className={table.th}>Assigned</th> : null}
            <th className={table.th}>Last update</th>
          </tr>
        </thead>
        <tbody>
          {threads.map((t) => {
            const unread = viewer === "staff" ? staffUnread(t) : customerUnread(t);
            return (
              <tr data-click-row="" key={t.id} className={table.row} data-ticket={t.number}>
                <td className={table.td}>
                  <RowLink href={`${base}/${t.id}`} className={cn("text-ink hover:underline", unread && "font-semibold")}>
                    {unread ? <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-brand align-middle" aria-label="New reply" /> : null}
                    {t.subject}
                  </RowLink>
                  <div className="text-xs text-muted">
                    #{t.number}
                    {t.kind === "chat" ? " · Chat" : ""}
                    {t.priority === "high" ? " · High priority" : ""}
                  </div>
                </td>
                {showPlace ? (
                  <td className={table.td}>
                    <div className="text-ink">{t.requesterName ?? "Someone who has left"}</div>
                    <div className="text-xs text-muted">{threadPlace(t)}</div>
                    {viewer === "staff" && t.selfManaged ? <Badge className="mt-1">Self-managed</Badge> : null}
                  </td>
                ) : null}
                <td className={table.td}>
                  <StatusBadge status={t.status} viewer={viewer} />
                </td>
                {viewer === "staff" ? <td className={cn(table.td, "text-muted")}>{t.assignedName ?? "Nobody"}</td> : null}
                <td className={cn(table.td, "whitespace-nowrap text-muted")}>{formatWhen(t.updatedAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function authorLabel(m: SupportMessage, thread: SupportThread, viewer: Viewer, staffNames: Map<string, string>): string {
  if (m.authorKind === "system") return "Update";
  if (m.authorKind === "ai") return "Assistant";
  if (m.authorKind === "staff") {
    if (viewer === "staff") return (m.authorId && staffNames.get(m.authorId)) || (thread.desk === "agency" ? "Your team" : "Support");
    // The agency's desk: the client sees their agency's name (white-label), never ASR's.
    return thread.desk === "agency" ? (thread.agencyName ?? "Support team") : "Support team";
  }
  return m.authorId && m.authorId === thread.requesterId ? (thread.requesterName ?? "Customer") : "Customer";
}

/** The conversation, oldest first. Staff notes are only ever loaded for staff (row-level security). */
export function TicketMessages({
  thread,
  messages,
  viewer,
  staffNames = new Map(),
  helpBase,
}: {
  thread: SupportThread;
  messages: SupportMessage[];
  viewer: Viewer;
  staffNames?: Map<string, string>;
  /** Where help articles open (`…/help` or `/admin/help/a`), for the guides the assistant linked. */
  helpBase?: string;
}) {
  return (
    <ol className="space-y-3" aria-label="Messages">
      {messages.map((m) => (
        <li key={m.id} data-message={m.authorKind}>
          {m.authorKind === "system" ? (
            <p className="text-center text-xs text-muted">
              {m.body} · {formatWhen(m.createdAt)}
            </p>
          ) : (
            <Card className={cn("p-4", m.internal && "border-warning/40 bg-warning/5", m.authorKind === "staff" && !m.internal && "border-brand/30")}>
              <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                <span className="font-medium text-ink">{authorLabel(m, thread, viewer, staffNames)}</span>
                {m.internal ? <Badge tone="warning">Note: not sent to the customer</Badge> : null}
                {m.via === "email" ? <span>by email</span> : m.via === "mcp" ? <span>from an AI app</span> : null}
                <span className="ml-auto">{formatWhen(m.createdAt)}</span>
              </div>
              <div className="text-sm whitespace-pre-wrap text-ink">{m.body}</div>
              {helpBase && m.articleSlugs.length ? (
                <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  <span className="text-muted">Guides:</span>
                  {m.articleSlugs.map((slug) => (
                    <Link key={slug} href={`${helpBase}/${slug}`} className="text-brand hover:underline">
                      {slug}
                    </Link>
                  ))}
                </p>
              ) : null}
            </Card>
          )}
        </li>
      ))}
    </ol>
  );
}

type Action = (s: ActionState, f: FormData) => Promise<ActionState>;

export function NewTicketForm({ action, accounts }: { action: Action; accounts?: { id: string; name: string }[] }) {
  return (
    <ActionForm action={action} className="space-y-4">
      {accounts ? (
        <SelectField label="About" name="about" defaultValue="">
          <option value="">The agency</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              Client account: {a.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <Field label="Subject" name="subject" required maxLength={200} placeholder="e.g. Contacts import stops at row 200" />
      <div>
        <Label htmlFor="t-body" hint="What you were doing, what happened, and what you expected">
          Describe the problem
        </Label>
        <Textarea id="t-body" name="body" rows={8} required maxLength={20000} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Checkbox name="high" label="It's urgent (something important has stopped working)" />
        <SubmitButton>Send to support</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function CustomerReplyForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} resetOnSuccess className="space-y-3">
      <Label htmlFor="r-body">Reply</Label>
      <Textarea id="r-body" name="body" rows={4} required maxLength={20000} />
      <div className="flex justify-end">
        <SubmitButton>Send reply</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function StaffReplyForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} resetOnSuccess className="space-y-3">
      <Label htmlFor="s-body" hint="Emailed to the customer unless it's a note">
        Reply
      </Label>
      <Textarea id="s-body" name="body" rows={5} required maxLength={20000} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Checkbox name="internal" label="Note for staff only (not sent)" />
        <div className="flex items-end gap-2">
          <SelectField label="Then set status" name="status" defaultValue="pending">
            <option value="pending">Waiting on customer</option>
            <option value="open">Open</option>
            <option value="solved">Solved</option>
          </SelectField>
          <SubmitButton>Send</SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}

export function NoTickets({ children }: { children?: ReactNode }) {
  return <EmptyState title="No tickets yet">{children ?? "When you contact support, your tickets show up here."}</EmptyState>;
}
