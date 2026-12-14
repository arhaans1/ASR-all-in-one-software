"use client";

import { Check, Mail, MessageCircle, MessagesSquare, Phone, SkipForward, Workflow } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, buttonClass, Card, CardBody, Label, Select, Textarea } from "@/components/ui";
import { openConversationAction } from "../../conversations/actions";
import { assignManualActionAction, finishManualActionAction } from "./actions";

export type ManualActionItem = {
  id: string;
  kind: "call" | "whatsapp" | "email" | "other";
  label: string;
  title: string;
  instructions: string;
  status: "pending" | "done" | "skipped" | "cancelled";
  note: string;
  contactId: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  whatsapp: string | null;
  workflowId: string;
  workflowName: string | null;
  assignedUserId: string | null;
  assigneeName: string | null;
  completedByName: string | null;
  /** Already formatted in the account's time zone. */
  completedAt: string | null;
  createdAt: string;
};
type Person = { value: string; label: string };

const ICONS = { call: Phone, whatsapp: MessageCircle, email: Mail, other: Check } as const;

function OpenAction({ item, subAccountId, people, canAutomations, canConversations }: { item: ManualActionItem; subAccountId: string; people: Person[]; canAutomations: boolean; canConversations: boolean }) {
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const finish = (outcome: "done" | "skipped") =>
    start(async () => {
      const r = await finishManualActionAction(subAccountId, [item.id], outcome, note);
      if (r?.error) toast.error(r.error);
      else toast.success(outcome === "done" ? "Marked done. The automation carries on." : "Skipped. The automation carries on.");
    });
  const assign = (userId: string) =>
    start(async () => {
      const r = await assignManualActionAction(subAccountId, item.id, userId || null);
      if (r?.error) toast.error(r.error);
      else toast.success(userId ? "Handed over." : "Now open to anyone.");
    });
  const Icon = ICONS[item.kind];
  const name = item.contactName ?? "A contact";
  return (
    <Card data-manual-action={item.id}>
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm text-muted">
              <Icon className="size-4" aria-hidden />
              <span>{item.label}</span>
              <span aria-hidden>·</span>
              <span>waiting since {item.createdAt}</span>
            </p>
            <h2 className="mt-1 font-semibold text-ink">{item.title}</h2>
            <p className="text-sm">
              {item.contactName ? (
                <Link href={`/s/${subAccountId}/contacts/${item.contactId}`} className="font-medium text-brand hover:underline">
                  {name}
                </Link>
              ) : (
                <span className="text-muted">{name}</span>
              )}
              {item.phone ? <span className="text-muted"> · {item.phone}</span> : null}
              {item.email ? <span className="text-muted"> · {item.email}</span> : null}
            </p>
          </div>
          <div className="w-52">
            <Label htmlFor={`who-${item.id}`}>Given to</Label>
            <Select id={`who-${item.id}`} value={item.assignedUserId ?? ""} disabled={pending} onChange={(e) => assign(e.target.value)}>
              <option value="">Anyone</option>
              {people.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {item.instructions ? <p className="whitespace-pre-line rounded-md bg-surface-muted p-3 text-sm">{item.instructions}</p> : null}
        <div className="flex flex-wrap items-center gap-2">
          {item.phone ? (
            <a href={`tel:${item.phone}`} className={buttonClass(item.kind === "call" ? "primary" : "secondary", "sm")}>
              <Phone /> Call
            </a>
          ) : null}
          {item.whatsapp ? (
            <a href={item.whatsapp} target="_blank" rel="noreferrer" className={buttonClass(item.kind === "whatsapp" ? "primary" : "secondary", "sm")}>
              <MessageCircle /> WhatsApp
            </a>
          ) : null}
          {item.email ? (
            <a href={`mailto:${item.email}`} className={buttonClass(item.kind === "email" ? "primary" : "secondary", "sm")}>
              <Mail /> Email
            </a>
          ) : null}
          {canConversations && item.contactName ? (
            <form action={openConversationAction.bind(null, subAccountId, item.contactId)}>
              <button type="submit" className={buttonClass("ghost", "sm")}>
                <MessagesSquare /> Conversation
              </button>
            </form>
          ) : null}
          {item.workflowName && canAutomations ? (
            <Link href={`/s/${subAccountId}/automations/${item.workflowId}`} className={buttonClass("ghost", "sm")}>
              <Workflow /> {item.workflowName}
            </Link>
          ) : item.workflowName ? (
            <span className="text-xs text-muted">From {item.workflowName}</span>
          ) : null}
        </div>
        <div>
          <Label htmlFor={`note-${item.id}`} hint="optional, shown in the automation's history">
            What happened
          </Label>
          <Textarea id={`note-${item.id}`} rows={2} maxLength={2000} value={note} disabled={pending} onChange={(e) => setNote(e.target.value)} placeholder="Spoke to them, booked a call for Friday" />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={() => finish("done")} aria-label={`Mark done: ${item.title} (${name})`}>
            <Check /> Mark done
          </Button>
          <Button type="button" variant="secondary" disabled={pending} onClick={() => finish("skipped")} aria-label={`Skip: ${item.title} (${name})`}>
            <SkipForward /> Skip
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}

function FinishedAction({ item, subAccountId }: { item: ManualActionItem; subAccountId: string }) {
  const Icon = ICONS[item.kind];
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 py-3" data-manual-action={item.id}>
      <div className="min-w-0">
        <p className="flex items-center gap-2 font-medium text-ink">
          <Icon className="size-4 text-muted" aria-hidden /> {item.title}
        </p>
        <p className="text-sm text-muted">
          {item.contactName ? (
            <Link href={`/s/${subAccountId}/contacts/${item.contactId}`} className="text-brand hover:underline">
              {item.contactName}
            </Link>
          ) : (
            "A contact"
          )}
          {item.workflowName ? ` · ${item.workflowName}` : ""}
        </p>
        {item.note ? <p className="mt-1 text-sm">“{item.note}”</p> : null}
      </div>
      <div className="text-right text-sm text-muted">
        <Badge tone={item.status === "done" ? "success" : "neutral"}>{item.status === "done" ? "Done" : "Skipped"}</Badge>
        <p className="mt-1">
          {item.completedByName ? `${item.completedByName}, ` : ""}
          {item.completedAt}
        </p>
      </div>
    </li>
  );
}

export function ManualActionList({ items, subAccountId, people, canAutomations, canConversations }: { items: ManualActionItem[]; subAccountId: string; people: Person[]; canAutomations: boolean; canConversations: boolean }) {
  if (items[0]?.status === "pending")
    return (
      <div className="space-y-3">
        {items.map((item) => (
          <OpenAction key={item.id} item={item} subAccountId={subAccountId} people={people} canAutomations={canAutomations} canConversations={canConversations} />
        ))}
      </div>
    );
  return (
    <Card>
      <CardBody>
        <ul className="divide-y divide-line">
          {items.map((item) => (
            <FinishedAction key={item.id} item={item} subAccountId={subAccountId} />
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
