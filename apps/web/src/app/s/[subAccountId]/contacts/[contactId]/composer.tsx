"use client";

import { CalendarDays, CheckSquare, Mail, MessageCircle, Phone, Pin, Send, StickyNote } from "lucide-react";
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { TaskFields } from "@/components/contact-tasks";
import { IntentLink as Link } from "@/components/intent-link";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { toLocalInput } from "@/lib/zone-time";
import { addTaskAction } from "../tasks/actions";
import { logCallAction } from "./call-actions";
import { composerNoteAction, sendFromContactAction } from "./record-actions";
import { emitRecord, useRecordEvent, type ComposerTab } from "./record-events";
import { whatsappGroupBlocker, type WhatsAppGroupTarget } from "./send-blockers";

const TABS: { key: ComposerTab; label: string; icon: ReactNode }[] = [
  { key: "note", label: "Note", icon: <StickyNote /> },
  { key: "whatsapp", label: "WhatsApp", icon: <MessageCircle /> },
  { key: "email", label: "Email", icon: <Mail /> },
  { key: "call", label: "Log call", icon: <Phone /> },
  { key: "task", label: "Task", icon: <CheckSquare /> },
  { key: "meeting", label: "Meeting", icon: <CalendarDays /> },
];

/**
 * One composer for everything you do with the contact (docs/CONTACTS.md "Contact page"): a note (pinned if you like),
 * a WhatsApp or an email (sent through their conversation, as in the inbox), a call to log, a task, or a meeting.
 * Only the open tab's form is on the page.
 */
export function Composer({
  subAccountId,
  contactId,
  tz,
  phone,
  email,
  people,
  userId,
  whatsapp,
  whatsappGroup,
  canEmail,
  canMessage,
  canBook,
  callOptions,
}: {
  /** "Call" (incoming / outgoing) and "How it went" choices, as [value, label]. */
  callOptions: { directions: [string, string][]; outcomes: [string, string][] };
  subAccountId: string;
  contactId: string;
  tz: string;
  phone: string | null;
  email: string | null;
  people: { value: string; label: string }[];
  userId: string;
  /** The WhatsApp channel to send on (the API first; always QR for a group), or null when none is connected. */
  whatsapp: "whatsapp" | "whatsapp_qr" | null;
  /** Set when the contact is a WhatsApp group: sent to from the number in it, with no phone. */
  whatsappGroup: WhatsAppGroupTarget | null;
  canEmail: boolean;
  /** Has Conversations and may send. */
  canMessage: boolean;
  canBook: boolean;
}) {
  const tabs = TABS.filter((t) => (t.key === "whatsapp" || t.key === "email" ? canMessage : t.key === "meeting" ? canBook : true));
  const [tab, setTab] = useState<ComposerTab>("note");
  const [focus, setFocus] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useRecordEvent((a) => {
    if (a.type !== "compose") return;
    if (!tabs.some((t) => t.key === a.tab)) return void toast.error(a.tab === "whatsapp" || a.tab === "email" ? "You can't send messages from this account." : "That isn't available here.");
    setTab(a.tab);
    setFocus((n) => n + 1);
  });
  useEffect(() => {
    if (!focus || !box.current) return;
    box.current.scrollIntoView({ behavior: "smooth", block: "center" });
    box.current.querySelector<HTMLElement>("textarea, input:not([type=hidden]), select")?.focus({ preventScroll: true });
  }, [focus, tab]);
  const id = useId();

  return (
    <div ref={box} className="scroll-mt-32 rounded-xl border border-line bg-surface shadow-xs" data-testid="composer">
      <div role="tablist" aria-label="Write" className="@container flex gap-1 overflow-x-auto border-b border-line px-2 [scrollbar-width:none]">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`${id}-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`${id}-panel`}
            onClick={() => setTab(t.key)}
            className={cn(
              "relative inline-flex h-11 shrink-0 items-center gap-1.5 px-2.5 text-sm font-medium whitespace-nowrap transition-colors [&_svg]:size-4 @max-[31rem]:px-2 @max-[31rem]:[&_svg]:hidden",
              tab === t.key ? "text-ink after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-ink" : "text-muted hover:text-ink",
            )}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className="p-3 sm:p-4">
        {tab === "note" ? <NotePanel subAccountId={subAccountId} contactId={contactId} /> : null}
        {tab === "whatsapp" ? <MessagePanel subAccountId={subAccountId} contactId={contactId} channel={whatsapp} to={phone} kind="whatsapp" group={whatsappGroup} /> : null}
        {tab === "email" ? <MessagePanel subAccountId={subAccountId} contactId={contactId} channel={canEmail ? "email" : null} to={email} kind="email" /> : null}
        {tab === "call" ? <CallPanel subAccountId={subAccountId} contactId={contactId} tz={tz} phone={phone} options={callOptions} /> : null}
        {tab === "task" ? (
          <ActionForm action={addTaskAction.bind(null, subAccountId, contactId)} resetOnSuccess successMessage="Task added." className="space-y-3">
            <TaskFields people={people} tz={tz} defaultAssignee={userId} idPrefix="composer-task" />
            <div className="flex justify-end">
              <SubmitButton>Create task</SubmitButton>
            </div>
          </ActionForm>
        ) : null}
        {tab === "meeting" ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">Book them into one of your calendars at a time you've agreed. They get the booking confirmation.</p>
            <Button type="button" onClick={() => emitRecord({ type: "book" })}>
              <CalendarDays /> Choose a time
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function NotePanel({ subAccountId, contactId }: { subAccountId: string; contactId: string }) {
  const [pin, setPin] = useState(false);
  return (
    <ActionForm action={composerNoteAction.bind(null, subAccountId, contactId)} resetOnSuccess successMessage="Note added." onSuccess={() => setPin(false)}>
      <Textarea name="body" required rows={3} maxLength={20_000} placeholder="Write a note… use @ to mention a teammate" aria-label="New note" className="min-h-24 resize-y border-transparent bg-surface-muted/60 focus:bg-surface" />
      <input type="hidden" name="pin" value={pin ? "on" : ""} />
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-pressed={pin}
          onClick={() => setPin((p) => !p)}
          title="Pin it to the top of the timeline"
          className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium", pin ? "bg-warning/15 text-warning" : "text-muted hover:bg-surface-muted hover:text-ink")}
        >
          <Pin className="size-4" aria-hidden /> {pin ? "Will be pinned" : "Pin"}
        </button>
        <SubmitButton>Add note</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** The WhatsApp and Email tabs. A WhatsApp group (`group`) needs no phone; when it can't be sent to, this says why instead. */
export function MessagePanel({
  subAccountId,
  contactId,
  channel,
  to,
  kind,
  group = null,
}: {
  subAccountId: string;
  contactId: string;
  channel: "whatsapp" | "whatsapp_qr" | "email" | null;
  to: string | null;
  kind: "whatsapp" | "email";
  group?: WhatsAppGroupTarget | null;
}) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, start] = useTransition();
  const box = useRef<HTMLTextAreaElement>(null);
  const label = kind === "email" ? "email" : "WhatsApp";
  const groupWhy = group ? whatsappGroupBlocker(group) : null;
  if (groupWhy)
    return (
      <p className="text-sm text-muted">
        {groupWhy}{" "}
        <Link href={`/s/${subAccountId}/conversations/channels?tab=whatsapp`} className="font-medium text-brand hover:underline">
          Open Channels
        </Link>
      </p>
    );
  if (!channel)
    return (
      <p className="text-sm text-muted">
        {kind === "email" ? "Email isn't set up for this account yet." : "No WhatsApp number is connected yet."}{" "}
        <Link href={`/s/${subAccountId}/conversations/channels?tab=${kind}`} className="font-medium text-brand hover:underline">
          Connect one
        </Link>
      </p>
    );
  if (!to && !group) return <p className="text-sm text-muted">{kind === "email" ? "Add their email address first (Contact info, on the left)." : "Add their phone number first (Contact info, on the left)."}</p>;
  const send = () =>
    start(async () => {
      const res = await sendFromContactAction(subAccountId, contactId, { channel, subject: kind === "email" ? subject : undefined, body });
      if (!res.ok) return void toast.error(res.error);
      if (res.data.status === "failed") {
        toast.error(`The ${label} couldn't be sent. Open the conversation to see why.`, {
          action: { label: "Open", onClick: () => window.location.assign(`/s/${subAccountId}/conversations?c=${res.data.conversationId}`) },
        });
        return;
      }
      toast.success(kind === "email" ? "Email sent." : "WhatsApp sent.");
      setBody("");
      setSubject("");
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (body.trim()) send();
      }}
      className="space-y-2"
    >
      <p className="text-xs text-muted">
        {group ? (
          <>
            To: <span className="font-medium text-ink">WhatsApp group</span> · from {group.number ?? "its number"}
          </>
        ) : (
          <>
            To <span className="font-medium text-ink">{to}</span>
            {kind === "whatsapp" ? " · free text only within 24 hours of their last message; use the inbox for templates and files." : " · your email signature is added."}
          </>
        )}
      </p>
      {kind === "email" ? <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" aria-label="Subject" maxLength={300} /> : null}
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        required
        rows={4}
        maxLength={kind === "email" ? 100_000 : 4096}
        placeholder={kind === "email" ? "Write your email…" : "Write a WhatsApp…"}
        aria-label={kind === "email" ? "Email text" : "WhatsApp text"}
        className="min-h-24 resize-y"
        ref={box}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <LibraryLinkPicker subAccountId={subAccountId} target={() => box.current} ariaLabel="Insert a link to a Library file" />
        <Button type="submit" disabled={busy || !body.trim()}>
          <Send /> {busy ? "Sending…" : kind === "email" ? "Send email" : "Send WhatsApp"}
        </Button>
      </div>
    </form>
  );
}

function CallPanel({ subAccountId, contactId, tz, phone, options }: { subAccountId: string; contactId: string; tz: string; phone: string | null; options: { directions: [string, string][]; outcomes: [string, string][] } }) {
  return (
    <ActionForm action={logCallAction.bind(null, subAccountId, contactId)} resetOnSuccess successMessage="Call logged." className="space-y-3">
      {phone ? (
        <a href={`tel:${phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline">
          <Phone className="size-4" /> Call {phone}
        </a>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="composer-call-direction">Call</Label>
          <Select id="composer-call-direction" name="direction" defaultValue="outbound">
            {options.directions.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="composer-call-outcome">How it went</Label>
          <Select id="composer-call-outcome" name="outcome" defaultValue="connected" required>
            {options.outcomes.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="composer-call-minutes">Minutes (optional)</Label>
          <Input id="composer-call-minutes" name="durationMinutes" type="number" min={0} max={1440} step="0.5" inputMode="decimal" />
        </div>
        <div>
          <Label htmlFor="composer-call-when">When</Label>
          <Input id="composer-call-when" name="calledAt" type="datetime-local" defaultValue={toLocalInput(new Date().toISOString(), tz)} />
        </div>
      </div>
      <div>
        <Label htmlFor="composer-call-notes">Notes</Label>
        <Textarea id="composer-call-notes" name="notes" rows={3} maxLength={10_000} placeholder="What was said, what happens next…" />
      </div>
      <div className="flex justify-end">
        <SubmitButton>Log call</SubmitButton>
      </div>
    </ActionForm>
  );
}
