"use client";

import type { getConversation, MessageAttachment, ShareLinkKind, TemplateChoice } from "@asr/core";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { emptyTemplateValue, TemplatePicker, type TemplateValue } from "@/components/whatsapp/template-picker";
import { ArrowLeft, CheckCheck, Check, Clock, AlertCircle, Ban, CalendarClock, ExternalLink, IndianRupee, Loader2, Lock, Mail, MessageCircle, Paperclip, Reply, Send, Sparkles, Star, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Avatar } from "./avatar";
import { useKeepAtBottom } from "@/lib/chat-viewport";
import { mergeThread, pageCaughtUp } from "./thread-merge";
import { BlockedBanner, MessageMenu, ThreadMenu } from "./thread-menu";
import { fillSnippetAction } from "./snippets/actions";
import { assignConversationAction, requestPaymentAction, cancelScheduledAction, markReadAction, markUnreadAction, sendMessageAction, setConversationAiAction, setConversationStatusAction, setStarredAction, suggestReplyAction, summarizeConversationAction, uploadAttachmentAction } from "./actions";

type Conv = NonNullable<Awaited<ReturnType<typeof getConversation>>>;
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileHref = (path: string) => `/api/attachments/${path.split("/").map(encodeURIComponent).join("/")}`;
const SOCIAL_KIND: Record<string, string> = { comment: "comment", dm: "DM", story_reply: "story reply", story_mention: "story mention", comment_reply: "reply", private_reply: "private reply" };
const channelLabel = (ch: string) => (ch === "whatsapp" ? "WhatsApp" : ch === "whatsapp_qr" ? "WhatsApp (QR)" : ch === "chat" ? "Website chat" : ch === "facebook" ? "Facebook" : ch === "instagram" ? "Instagram" : "Email");

/** Refreshes the inbox every 15 seconds while the tab is visible (new WhatsApp messages); every 5 during a website chat. */
export function AutoRefresh({ every = 15_000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, every);
    return () => clearInterval(id);
  }, [router, every]);
  return null;
}

function StatusIcon({ status }: { status: string }) {
  if (status === "scheduled") return <CalendarClock className="size-3" aria-label="Scheduled" />;
  if (status === "cancelled") return <Ban className="size-3" aria-label="Cancelled" />;
  if (status === "queued") return <Clock className="size-3" aria-label="Sending" />;
  if (status === "failed") return <AlertCircle className="size-3 text-red-300" aria-label="Failed" />;
  if (status === "read") return <CheckCheck className="size-3 text-sky-200" aria-label="Read" />;
  if (status === "delivered") return <CheckCheck className="size-3" aria-label="Delivered" />;
  return <Check className="size-3" aria-label="Sent" />;
}

/** The "Links" menu's groups, in order. */
const LINK_GROUPS: [ShareLinkKind, string][] = [
  ["product", "Payment links"],
  ["calendar", "Booking calendars"],
  ["form", "Forms"],
  ["page", "Pages"],
  ["webinar", "Webinars"],
  ["trigger_link", "Trigger links (tracked)"],
];

export function Thread({
  subAccountId,
  conversation: c,
  channels,
  backHref,
  templates = [],
  team = [],
  snippets = [],
  links = [],
  signature = null,
  meId,
  timezone = "Asia/Kolkata",
  canManage = false,
  canDelete = false,
  qrNumbers = [],
  aiChannels = [],
  canRequestPayment = false,
  paymentOnline = true,
}: {
  subAccountId: string;
  conversation: Conv;
  channels: string[];
  backHref: string;
  templates?: TemplateChoice[];
  team?: { userId: string; name: string }[];
  /** Saved replies (docs/CONVERSATIONS.md "Snippets"). */
  snippets?: { id: string; name: string }[];
  /** The account's public links (docs/CONVERSATIONS.md "Insert a link"): checkout, booking, form, page and webinar addresses, and trigger links signed for this contact. */
  links?: { kind: ShareLinkKind; name: string; url: string }[];
  /** The person's own email signature (docs/CONVERSATIONS.md "Email signature"), or null. */
  signature?: string | null;
  meId?: string;
  /** The account's time zone: "Send later" times are in it. */
  timezone?: string;
  /** Admins can cancel anyone's scheduled message. */
  canManage?: boolean;
  /** "Send messages": Delete message / Delete conversation (docs/CONVERSATIONS.md "Deleting messages and conversations"). */
  canDelete?: boolean;
  /** WhatsApp (QR) numbers (docs/CONVERSATIONS.md "WhatsApp (QR) numbers"): the composer's "From" picker. */
  qrNumbers?: { id: string; label: string; phone: string | null; linked: boolean }[];
  /** The channels AI replies are on for (docs/CONVERSATIONS.md "AI replies"); empty when it's off. */
  aiChannels?: string[];
  /** "Request payment" (docs/CONVERSATIONS.md "Request a payment"): the person can make invoices. */
  canRequestPayment?: boolean;
  /** A payment gateway is connected, so a requested invoice can be paid online (otherwise it shows bank details only). */
  paymentOnline?: boolean;
}) {
  const router = useRouter();
  // Re-checked every minute and whenever the thread refreshes (a reply opens the window, 24 hours close it).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const whatsappOpen = !!c.lastInboundWhatsappAt && now - new Date(c.lastInboundWhatsappAt).getTime() < 24 * 3_600_000;
  /** Facebook / Instagram DMs are "dm:<social account id>" (only within 24 hours of the contact's last DM). */
  type Send = "email" | "whatsapp" | "whatsapp_qr" | "note" | "chat" | `dm:${string}`;
  const lastChannel = c.messages.filter((m) => m.channel !== "note").at(-1)?.channel;
  const dmOpen = c.social.identities.find((i) => i.windowOpen);
  const hasChat = channels.includes("chat") && c.messages.some((m) => m.channel === "chat");
  /** A WhatsApp group contact (docs/CONVERSATIONS.md "WhatsApp groups"): sent to only by WhatsApp (QR), from the number in the group. */
  const group = !!c.waGroupJid;
  const defaultChannel: Send = group
    ? channels.includes("whatsapp_qr") && c.waGroupChannelId
      ? "whatsapp_qr"
      : "note"
    : (lastChannel === "facebook" || lastChannel === "instagram") && dmOpen
      ? `dm:${dmOpen.accountId}`
      : lastChannel === "chat" && hasChat
      ? "chat"
      : channels.includes("whatsapp_qr") && c.phone && (lastChannel === "whatsapp_qr" || !(whatsappOpen && channels.includes("whatsapp")))
      ? "whatsapp_qr"
      : whatsappOpen && channels.includes("whatsapp") && c.phone
        ? "whatsapp"
        : channels.includes("email") && c.email
          ? "email"
          : "note";
  const [channel, setChannel] = useState<Send>(defaultChannel);
  /** Answering a Facebook / Instagram comment: publicly under it, or with a private reply (one DM per comment, within 7 days). */
  const [reply, setReply] = useState<{ kind: "comment_reply" | "private_reply"; commentId: string; platform: "facebook" | "instagram"; snippet: string } | null>(null);
  const dmIdentity = channel.startsWith("dm:") ? c.social.identities.find((i) => `dm:${i.accountId}` === channel) ?? null : null;
  const social = !!reply || channel.startsWith("dm:");
  /** WhatsApp (QR) number to send from; "" = automatic (this thread's number, the contact owner's, yours, the default). */
  const [qrFrom, setQrFrom] = useState("");
  const qrPhone = (id: string | null) => (id ? qrNumbers.find((n) => n.id === id)?.phone ?? null : null);
  const stickyQr = qrNumbers.find((n) => n.id === c.whatsappQrChannelId);
  const [body, setBody] = useState("");
  const [subject, setSubject] = useState("");
  /** Email copies: shown once "Cc / Bcc" is pressed (addresses separated by commas). */
  const [copies, setCopies] = useState(false);
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [addSignature, setAddSignature] = useState(true);
  // null until the person ticks or unticks it: then it follows the window, so a reply that arrives while the
  // thread is open switches the composer to free-form instead of staying on "template needed".
  const [templateChoice, setUseTemplate] = useState<boolean | null>(null);
  const useTemplate = templateChoice ?? !whatsappOpen;
  const [tpl, setTpl] = useState<TemplateValue>(emptyTemplateValue);
  const templateMode = channel === "whatsapp" && (useTemplate || !whatsappOpen);
  const chosen = templates.find((t) => t.name === tpl.name && t.language === tpl.language) ?? null;
  const [files, setFiles] = useState<MessageAttachment[]>([]);
  /** "Send later" (docs/CONVERSATIONS.md): a time in the account's time zone. */
  const [later, setLater] = useState(false);
  const [sendAt, setSendAt] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const bodyBox = useRef<HTMLTextAreaElement>(null);
  const [filling, setFilling] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  /** "Suggest a reply" (docs/CONVERSATIONS.md): the AI's draft goes into the box; nothing is sent. */
  const suggest = async () => {
    if (body.trim() && !window.confirm("Replace what you've written with a suggested reply?")) return;
    setSuggesting(true);
    const res = await suggestReplyAction(subAccountId, c.id, channel, "");
    setSuggesting(false);
    if (!res.ok) return void toast.error(res.error);
    setBody(res.data);
    bodyBox.current?.focus();
  };
  /** Drops a snippet (merge fields filled for this contact) in at the cursor; its subject fills an empty email subject. */
  const insertSnippet = async (id: string) => {
    setFilling(true);
    const r = await fillSnippetAction(subAccountId, id, c.contactId);
    setFilling(false);
    if (!r.ok) return void toast.error(r.error);
    insertText(r.data.body);
    if (channel === "email" && !subject.trim() && r.data.subject) setSubject(r.data.subject);
  };
  /** Puts text in at the cursor (replacing a selection) and leaves the cursor after it. */
  const insertText = (text: string) => {
    const el = bodyBox.current;
    // The text and cursor both from the box itself: state can be a keystroke behind it (e.g. Enter, then a link).
    const value = el ? el.value : body;
    const at = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    setBody(value.slice(0, at) + text + value.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + text.length, at + text.length);
    });
  };
  /** A link on its own, with a space before it when it would run into the text. */
  const insertLink = (url: string) => {
    const el = bodyBox.current;
    const before = el ? el.value.slice(0, el.selectionStart) : body;
    insertText((before && !/\s$/.test(before) ? " " : "") + url);
  };
  /** "Request payment" (docs/CONVERSATIONS.md "Request a payment"): a one-line invoice whose link goes into the reply. */
  const [payOpen, setPayOpen] = useState(false);
  const [payFor, setPayFor] = useState("");
  const [payAmount, setPayAmount] = useState("");
  const [payGst, setPayGst] = useState("0");
  const [paying, setPaying] = useState(false);
  const requestPayment = async () => {
    setPaying(true);
    const r = await requestPaymentAction(subAccountId, c.contactId, { description: payFor, amount: payAmount, gstRate: payGst });
    setPaying(false);
    if (!r.ok) return void toast.error(r.error);
    insertText((body && !/\s$/.test(body) ? "\n" : "") + r.data.message);
    if (channel === "email" && !subject.trim()) setSubject(`Payment request: ${payFor.trim()}`);
    toast.success(`Invoice ${r.data.number} made and marked sent. Check the message, then send it.`);
    setPayOpen(false);
    setPayFor("");
    setPayAmount("");
    setPayGst("0");
  };
  const canAttach = !templateMode && channel !== "chat" && !social;
  /** Do not disturb (docs/CONTACTS.md): nothing goes out on that channel. */
  const dndFor = (ch: string) => (ch === "email" ? c.dndChannels.includes("email") : ch === "whatsapp" || ch === "whatsapp_qr" ? c.dndChannels.includes("whatsapp") : false);
  const dnd = dndFor(channel);
  const canSend = social ? !uploading && !!body.trim() && (!!reply || !!dmIdentity?.windowOpen) : dnd || (later && channel !== "note" && channel !== "chat" && (!sendAt || files.length > 0)) ? false : templateMode ? !!chosen && tpl.params.length >= chosen.variables && tpl.params.every((p) => p.trim()) : !uploading && (!!body.trim() || (canAttach && files.length > 0));
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(list).slice(0, 5 - files.length)) {
        const form = new FormData();
        form.set("file", f);
        const res = await uploadAttachmentAction(subAccountId, form);
        if (!res.ok) toast.error(res.error);
        else setFiles((prev) => [...prev, res.data]);
      }
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const [pending, start] = useTransition();
  const scheduling = later && channel !== "note" && channel !== "chat" && !social;
  const nowLocal = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date()).replace(" ", "T");
  const zoneTime = new Intl.DateTimeFormat("en-IN", { timeZone: timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  // What "Send" returned: shown at once, before (or if) the page's refresh brings it (docs/CONVERSATIONS.md).
  // Once the page has the newest sent message, the page alone is the thread (so a message deleted later goes away).
  const [sent, setSent] = useState<typeof c.messages>([]);
  const caughtUp = pageCaughtUp(c.messages, sent);
  useEffect(() => {
    if (caughtUp && sent.length) setSent([]);
  }, [caughtUp, sent.length]);
  const all = caughtUp ? c.messages : mergeThread(c.messages, sent);
  const visible = all.filter((m) => m.status !== "scheduled");
  const upcoming = all.filter((m) => m.status === "scheduled").sort((a, b) => new Date(a.scheduledFor!).getTime() - new Date(b.scheduledFor!).getTime());
  const cancel = (id: string) =>
    start(async () => {
      const res = await cancelScheduledAction(subAccountId, id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Scheduled message cancelled.");
      router.refresh();
    });
  const end = useRef<HTMLDivElement>(null);
  const messageList = useRef<HTMLDivElement>(null);
  useKeepAtBottom(messageList);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [all.length]);
  useEffect(() => {
    if (c.unreadCount > 0) void markReadAction(subAccountId, c.id);
  }, [c.id, c.unreadCount, subAccountId]);

  const send = () =>
    start(async () => {
      const res = await sendMessageAction(
        subAccountId,
        c.id,
        reply
          ? { channel: reply.platform, body, social: { kind: reply.kind, commentId: reply.commentId } }
          : dmIdentity
          ? { channel: dmIdentity.platform, body, social: { kind: "dm", accountId: dmIdentity.accountId } }
          : templateMode && chosen
          ? { channel: "whatsapp", body: "", template: { id: chosen.id, params: tpl.params, header: tpl.header, urlButtons: tpl.urlButtons }, sendAt: scheduling ? sendAt : undefined }
          : { channel: channel as Exclude<Send, `dm:${string}`>, body, subject: channel === "email" ? subject : undefined, signature: channel === "email" && !!signature && addSignature, ...(channel === "email" && copies ? { cc, bcc } : {}), attachments: canAttach ? files : [], sendAt: scheduling ? sendAt : undefined, qrChannelId: channel === "whatsapp_qr" ? qrFrom : undefined },
      );
      if (!res.ok) return void toast.error(res.error);
      setSent(res.data.messages);
      if (res.data.status === "failed") toast.error("Couldn't send. See the message for details.");
      if (res.data.status === "scheduled") {
        toast.success("Scheduled.");
        setLater(false);
        setSendAt("");
      }
      setBody("");
      setSubject("");
      setCc("");
      setBcc("");
      setCopies(false);
      setFiles([]);
      setReply(null);
      setTpl(emptyTemplateValue);
      router.refresh();
    });

  return (
    <>
      {/* On a phone the assignee and Close wrap onto a second line instead of squeezing the name. */}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <Link href={backHref} className="text-muted hover:text-ink lg:hidden" aria-label="Back to conversations">
          <ArrowLeft className="size-5" />
        </Link>
        <div className="flex min-w-0 flex-1 basis-40 items-center gap-3">
          <Avatar name={c.name} channel={lastChannel ?? null} className="hidden sm:block" />
          <div className="min-w-0">
            <Link href={`/s/${subAccountId}/contacts/${c.contactId}`} className="block truncate font-semibold text-ink hover:underline">{c.name}</Link>
            <p className="truncate text-xs text-muted">{group ? (c.waGroupChannelId ? `WhatsApp group · from ${qrPhone(c.waGroupChannelId) ?? "its number"}` : "WhatsApp group (turned off)") : [c.phone, c.email].filter(Boolean).join(" · ") || "No phone or email"}</p>
          </div>
        </div>
        <button
          type="button"
          disabled={pending}
          aria-pressed={c.starred}
          aria-label={c.starred ? "Unstar" : "Star"}
          title={c.starred ? "Unstar" : "Star (find it again under Starred)"}
          className={cn("rounded-md p-1.5 hover:bg-surface-muted", c.starred ? "text-amber-500" : "text-muted hover:text-ink")}
          onClick={() =>
            start(async () => {
              const res = await setStarredAction(subAccountId, c.id, !c.starred);
              if (!res.ok) toast.error(res.error);
              else router.refresh();
            })
          }
        >
          <Star className={cn("size-4", c.starred && "fill-current")} />
        </button>
        <button
          type="button"
          disabled={pending}
          aria-label="Mark as unread"
          title="Mark as unread"
          className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink"
          onClick={() =>
            start(async () => {
              const res = await markUnreadAction(subAccountId, c.id);
              if (!res.ok) toast.error(res.error);
              // Leave the thread, or opening it would mark it read again straight away.
              else router.push(backHref);
            })
          }
        >
          <Mail className="size-4" />
        </button>
        <SummaryButton subAccountId={subAccountId} conversationId={c.id} />
        <Select
          aria-label="Assigned to"
          className="h-8 w-auto max-w-44 text-xs"
          value={c.assignedUserId ?? ""}
          disabled={pending}
          onChange={(e) => {
            const userId = e.target.value || null;
            start(async () => {
              const res = await assignConversationAction(subAccountId, c.id, userId);
              if (!res.ok) toast.error(res.error);
              else router.refresh();
            });
          }}
        >
          <option value="">Unassigned</option>
          {team.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.userId === meId ? `${m.name} (you)` : m.name}
            </option>
          ))}
          {c.assignedUserId && !team.some((m) => m.userId === c.assignedUserId) ? <option value={c.assignedUserId}>{c.assignedName ?? "Former member"}</option> : null}
        </Select>
        <Button
          size="sm"
          variant="secondary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await setConversationStatusAction(subAccountId, c.id, c.status === "open" ? "closed" : "open");
              if (!res.ok) toast.error(res.error);
              else router.refresh();
            })
          }
        >
          {c.status === "open" ? "Close" : "Reopen"}
        </Button>
        <ThreadMenu subAccountId={subAccountId} contactId={c.contactId} conversationId={c.id} name={c.name} blocked={!!c.messagesBlockedAt} canDelete={canDelete} backHref={backHref} />
      </header>
      {c.messagesBlockedAt ? <BlockedBanner subAccountId={subAccountId} contactId={c.contactId} name={c.name} /> : null}
      {c.messages.some((m) => m.direction === "inbound" && aiChannels.includes(m.channel)) ? <AiBanner subAccountId={subAccountId} c={c} /> : null}
      <div ref={messageList} className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain bg-surface-muted/40 p-4">
        {all.length === 0 ? <p className="py-10 text-center text-sm text-muted">No messages yet. Say hello below.</p> : null}
        {visible.map((m) => {
          const mine = m.direction !== "inbound";
          return (
            <div key={m.id} id={m.direction === "note" ? `note-${m.id}` : undefined} className={cn("flex", mine ? "justify-end" : "justify-start")}>
              <div
                className={cn(
                  "max-w-[80%] rounded-2xl px-3.5 py-2 text-sm shadow-xs",
                  m.direction === "note" ? "border border-amber-200 bg-amber-50 text-amber-950" : mine ? "bg-brand text-on-brand" : "bg-surface text-ink ring-1 ring-line",
                )}
              >
                {m.direction === "note" ? <p className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide opacity-70">Internal note</p> : null}
                {m.subject ? <p className="font-semibold">{m.subject}</p> : null}
                {m.cc?.length || m.bcc?.length ? (
                  <p className="text-[11px] opacity-80">
                    {m.cc?.length ? `Cc: ${m.cc.join(", ")}` : ""}
                    {m.cc?.length && m.bcc?.length ? " · " : ""}
                    {m.bcc?.length ? `Bcc: ${m.bcc.join(", ")}` : ""}
                  </p>
                ) : null}
                {m.body ? <p className="whitespace-pre-wrap break-words">{m.body}</p> : null}
                {m.social?.mediaUrl ? (
                  <a href={m.social.mediaUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs underline-offset-2 hover:underline">
                    Open attachment <ExternalLink className="size-3" />
                  </a>
                ) : null}
                {m.attachments?.length ? (
                  <ul className="mt-1.5 space-y-1">
                    {m.attachments.map((a) => (
                      <li key={a.path}>
                        <a href={fileHref(a.path)} target="_blank" rel="noreferrer" className={cn("inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs underline-offset-2 hover:underline", mine && m.direction !== "note" ? "bg-white/15" : "bg-surface-muted")}>
                          <Paperclip className="size-3 shrink-0" />
                          <span className="truncate">{a.name}</span>
                          <span className="shrink-0 opacity-70">{size(a.size)}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className={cn("mt-1 flex items-center justify-end gap-1 text-[11px]", mine && m.direction !== "note" ? "text-white/75" : "text-muted")}>
                  {m.channel !== "note" ? <span>{channelLabel(m.channel)}{m.social ? ` ${SOCIAL_KIND[m.social.kind] ?? ""}` : ""} ·</span> : null}
                  {m.social?.permalink ? (
                    <a href={m.social.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline" title="Open the post on Facebook / Instagram">
                      Post <ExternalLink className="size-3" /> ·
                    </a>
                  ) : null}
                  {m.channel === "whatsapp_qr" && qrNumbers.length > 1 && qrPhone(m.messagingChannelId) ? <span title={m.direction === "inbound" ? "Received on this number" : "Sent from this number"}>{qrPhone(m.messagingChannelId)} ·</span> : null}
                  {m.origin === "ai" ? <span title="Written and sent by AI replies">AI ·</span> : null}
                  {m.origin === "mailbox" ? <span title="Sent from the connected mailbox (Gmail, Outlook…), not from this app">Sent from mailbox ·</span> : null}
                  {m.sentByName && mine ? <span>{m.sentByName} ·</span> : null}
                  {zoneTime.format(new Date(m.createdAt))}
                  {m.direction === "outbound" ? <StatusIcon status={m.status} /> : null}
                  {canDelete ? <MessageMenu subAccountId={subAccountId} messageId={m.id} note={m.direction === "note"} onDark={mine && m.direction !== "note"} /> : null}
                </p>
                {m.status === "failed" && m.error ? <p className="mt-1 text-[11px] text-red-100">{m.error}</p> : null}
                {m.direction === "inbound" && c.social.comments[m.id] ? (() => {
                  const cm = c.social.comments[m.id]!;
                  return (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-line pt-1.5 text-[11px]">
                      <button type="button" className="inline-flex items-center gap-1 rounded-md bg-surface-muted px-2 py-0.5 font-medium text-ink hover:bg-line" onClick={() => setReply({ kind: "comment_reply", commentId: cm.commentId, platform: cm.platform, snippet: m.body.slice(0, 60) })}>
                        <Reply className="size-3" /> {cm.replied ? "Reply again" : "Reply publicly"}
                      </button>
                      {cm.canPrivateReply ? (
                        <button type="button" className="inline-flex items-center gap-1 rounded-md bg-surface-muted px-2 py-0.5 font-medium text-ink hover:bg-line" title={`One private reply per comment, until ${zoneTime.format(new Date(cm.privateReplyBefore))}`} onClick={() => setReply({ kind: "private_reply", commentId: cm.commentId, platform: cm.platform, snippet: m.body.slice(0, 60) })}>
                          <Lock className="size-3" /> Private reply
                        </button>
                      ) : (
                        <span className="text-muted">{cm.privateReplied ? "Private reply sent" : "Private reply no longer possible (7 days)"}</span>
                      )}
                    </div>
                  );
                })() : null}
                {m.status === "cancelled" ? <p className="mt-1 text-[11px] text-white/75">Cancelled (was scheduled for {m.scheduledFor ? zoneTime.format(new Date(m.scheduledFor)) : "later"})</p> : null}
              </div>
            </div>
          );
        })}
        {upcoming.length ? (
          <div className="space-y-2 border-t border-dashed border-line pt-3">
            <p className="text-center text-xs font-medium text-muted">Scheduled</p>
            {upcoming.map((m) => (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[80%] rounded-2xl border border-dashed border-brand/50 bg-surface px-3.5 py-2 text-sm text-ink">
                  {m.subject ? <p className="font-semibold">{m.subject}</p> : null}
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                  <div className="mt-1 flex items-center justify-end gap-2 text-[11px] text-muted">
                    <span className="inline-flex items-center gap-1">
                      <CalendarClock className="size-3" />
                      {m.channel === "whatsapp" ? "WhatsApp" : m.channel === "whatsapp_qr" ? "WhatsApp (QR)" : "Email"} · {zoneTime.format(new Date(m.scheduledFor!))}
                      {m.sentByName ? ` · ${m.sentByName}` : ""}
                    </span>
                    {m.sentBy === meId || canManage ? (
                      <button type="button" disabled={pending} onClick={() => cancel(m.id)} className="font-medium text-danger hover:underline">
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        <div ref={end} />
      </div>
      <form
        data-chat-composer=""
        className="space-y-2 border-t border-line p-3 max-lg:max-h-[60%] max-lg:shrink-0 max-lg:overflow-y-auto max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend) send();
        }}
      >
        {dnd ? (
          <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger" role="status">
            Do not disturb is on for {channel === "email" ? "email" : "WhatsApp"} for this contact, so nothing can be sent there. If they&apos;ve asked to hear from you again, turn it off on their{" "}
            <Link href={`/s/${subAccountId}/contacts/${c.contactId}`} className="font-medium underline">
              contact page
            </Link>
            .
          </p>
        ) : null}
        {reply ? (
          <div className="flex items-center gap-2 rounded-lg bg-brand/10 px-3 py-1.5 text-xs text-ink" role="status">
            {reply.kind === "comment_reply" ? <Reply className="size-3.5 text-brand" /> : <Lock className="size-3.5 text-brand" />}
            <span className="min-w-0 flex-1 truncate">
              {reply.kind === "comment_reply" ? "Public reply" : "Private reply (DM)"} on {reply.platform === "facebook" ? "Facebook" : "Instagram"} to &ldquo;{reply.snippet}&rdquo;
            </span>
            <button type="button" aria-label="Cancel reply" onClick={() => setReply(null)} className="text-muted hover:text-ink">
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}
        {dmIdentity && !dmIdentity.windowOpen ? (
          <p className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-ink" role="status">
            Meta only allows replies within 24 hours of the contact&apos;s last message, so this DM can&apos;t be sent now. Wait for them to write again.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Select value={channel} disabled={!!reply} onChange={(e) => setChannel(e.target.value as Send)} aria-label="Send as" className="h-8 w-auto text-xs">
            {channels.includes("whatsapp_qr") ? <option value="whatsapp_qr" disabled={group ? !c.waGroupChannelId : !c.phone}>WhatsApp (QR){group && !c.waGroupChannelId ? " (group turned off)" : dndFor("whatsapp") ? " (Do not disturb)" : ""}</option> : null}
            {channels.includes("whatsapp") ? <option value="whatsapp" disabled={!c.phone || group}>WhatsApp{dndFor("whatsapp") ? " (Do not disturb)" : !whatsappOpen ? " (24h window closed)" : ""}</option> : null}
            {channels.includes("email") ? <option value="email" disabled={!c.email}>Email{dndFor("email") ? " (Do not disturb)" : ""}</option> : null}
            {hasChat ? <option value="chat">Website chat</option> : null}
            {c.social.identities.map((i) => (
              <option key={i.accountId} value={`dm:${i.accountId}`} disabled={!i.windowOpen}>
                {i.platform === "facebook" ? "Messenger" : "Instagram DM"} · {i.accountName}
                {i.windowOpen ? "" : " (24h window closed)"}
              </option>
            ))}
            <option value="note">Internal note</option>
          </Select>
          {channel === "whatsapp_qr" && qrNumbers.length > 1 && !group ? (
            <Select value={qrFrom} onChange={(e) => setQrFrom(e.target.value)} aria-label="Send from" className="h-8 w-auto text-xs">
              <option value="">From: automatic{stickyQr?.phone ? ` (${stickyQr.phone})` : ""}</option>
              {qrNumbers.map((n) => (
                <option key={n.id} value={n.id} disabled={!n.linked}>
                  From: {n.label}
                  {n.linked ? "" : " (not linked)"}
                </option>
              ))}
            </Select>
          ) : null}
          {/* Subject (and Cc / Bcc) get a full-width row under the tools, so they're never squeezed. */}
          {channel === "email" ? <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" aria-label="Subject" className="order-last h-8 basis-full text-sm" /> : null}
          {channel === "email" && !copies ? (
            <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={() => setCopies(true)}>
              Cc / Bcc
            </Button>
          ) : null}
          {channel === "email" && copies ? (
            <>
              <Input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Cc: name@example.com, …" aria-label="Cc" className="order-last h-8 min-w-48 flex-1 text-sm" />
              <Input value={bcc} onChange={(e) => setBcc(e.target.value)} placeholder="Bcc (hidden from others)" aria-label="Bcc" className="order-last h-8 min-w-48 flex-1 text-sm" />
            </>
          ) : null}
          {!templateMode ? (
            <Select
              value=""
              disabled={filling}
              onChange={(e) => {
                if (e.target.value === "manage") router.push(`/s/${subAccountId}/conversations/snippets`);
                else if (e.target.value) void insertSnippet(e.target.value);
              }}
              aria-label="Insert a snippet"
              className="h-8 w-auto text-xs"
            >
              <option value="">{filling ? "Inserting…" : "Snippets"}</option>
              {snippets.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
              <option value="manage">{snippets.length ? "Manage snippets…" : "Add snippets…"}</option>
            </Select>
          ) : null}
          {!templateMode && channel !== "note" ? (
            <Button type="button" size="sm" variant="secondary" className="h-8 text-xs" disabled={suggesting} onClick={() => void suggest()} title="Draft a reply with your AI; check it before sending">
              {suggesting ? <Loader2 className="animate-spin" /> : <Sparkles />} <span className="max-xl:sr-only">{suggesting ? "Writing…" : "Suggest a reply"}</span>
            </Button>
          ) : null}
          {!templateMode && links.length ? (
            <Select
              value=""
              onChange={(e) => {
                if (e.target.value) insertLink(e.target.value);
              }}
              aria-label="Insert a link"
              className="h-8 w-auto text-xs"
            >
              <option value="">Links</option>
              {LINK_GROUPS.map(([kind, label]) => {
                const group = links.filter((l) => l.kind === kind);
                return group.length ? (
                  <optgroup key={kind} label={label}>
                    {group.map((l) => (
                      <option key={l.url} value={l.url}>{l.name}</option>
                    ))}
                  </optgroup>
                ) : null;
              })}
            </Select>
          ) : null}
          {!templateMode ? <LibraryLinkPicker subAccountId={subAccountId} onLink={insertLink} className="h-8 text-xs" ariaLabel="Insert a link to a Library file" /> : null}
          {!templateMode && channel !== "note" && canRequestPayment ? (
            <Button type="button" size="sm" variant="secondary" className="h-8 text-xs" aria-expanded={payOpen} onClick={() => setPayOpen((v) => !v)} title="Make a one-line invoice for any amount and put its payment link in your reply">
              <IndianRupee /> <span className="max-xl:sr-only">Request payment</span>
            </Button>
          ) : null}
          {channel === "note" && team.some((m) => m.userId !== meId) ? (
            <Select
              value=""
              onChange={(e) => {
                const who = team.find((m) => m.userId === e.target.value);
                if (!who) return;
                const before = bodyBox.current ? bodyBox.current.value.slice(0, bodyBox.current.selectionStart) : body;
                insertText((before && !/\s$/.test(before) ? " " : "") + `@${who.name} `);
              }}
              aria-label="Mention a teammate"
              title="They get an alert in the app and by email"
              className="h-8 w-auto text-xs"
            >
              <option value="">@ Mention</option>
              {team
                .filter((m) => m.userId !== meId)
                .map((m) => (
                  <option key={m.userId} value={m.userId}>{m.name}</option>
                ))}
            </Select>
          ) : null}
          {channel === "whatsapp" ? (
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={templateMode} disabled={!whatsappOpen} onChange={(e) => setUseTemplate(e.target.checked)} />
              Approved template{!whatsappOpen ? " (needed: 24-hour window closed)" : ""}
            </label>
          ) : null}
          {social ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted">
              <MessageCircle className="size-3.5" /> Sent through Meta straight away
            </span>
          ) : null}
          {channel === "email" ? (
            signature ? (
              <label className="flex items-center gap-1.5 text-xs text-muted" title={signature}>
                <input type="checkbox" checked={addSignature} onChange={(e) => setAddSignature(e.target.checked)} />
                Add my signature
              </label>
            ) : (
              <Link href="/account/email" className="text-xs text-muted hover:text-ink hover:underline">
                Add an email signature
              </Link>
            )
          ) : null}
          {channel !== "note" && channel !== "chat" && !social ? (
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} />
              Send later
            </label>
          ) : null}
        </div>
        {payOpen && !templateMode && channel !== "note" && canRequestPayment ? (
          <div
            role="group"
            aria-label="Request payment"
            className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-surface-muted p-2 text-xs"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (payFor.trim() && payAmount.trim() && !paying) void requestPayment();
              }
            }}
          >
            <label className="flex min-w-48 flex-1 flex-col gap-1 text-muted">
              What it&apos;s for
              <Input value={payFor} onChange={(e) => setPayFor(e.target.value)} maxLength={200} placeholder="Coaching call, 1 hour" className="h-8 text-sm" autoFocus />
            </label>
            <label className="flex w-32 flex-col gap-1 text-muted">
              Amount (₹)
              <Input value={payAmount} onChange={(e) => setPayAmount(e.target.value)} inputMode="decimal" placeholder="2000" className="h-8 text-sm" />
            </label>
            <label className="flex w-28 flex-col gap-1 text-muted">
              GST
              <Select value={payGst} onChange={(e) => setPayGst(e.target.value)} className="h-8 text-sm">
                <option value="0">No GST</option>
                <option value="5">+ 5%</option>
                <option value="12">+ 12%</option>
                <option value="18">+ 18%</option>
                <option value="28">+ 28%</option>
              </Select>
            </label>
            <Button type="button" size="sm" className="h-8" disabled={paying || !payFor.trim() || !payAmount.trim()} onClick={() => void requestPayment()}>
              {paying ? <Loader2 className="animate-spin" /> : null} Add payment link
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setPayOpen(false)}>
              Cancel
            </Button>
            <p className="basis-full text-muted">Makes an invoice for this contact, marked sent, and puts its link in your reply.{paymentOnline ? " They can pay it online." : null}</p>
            {paymentOnline ? null : (
              <p className="basis-full rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-ink" data-pay-offline>
                No payment gateway is connected, so this invoice can&apos;t be paid online: it shows your bank details only.{" "}
                <Link href={`/s/${subAccountId}/payments/gateways`} className="font-medium underline">
                  Connect a gateway under Payments
                </Link>
              </p>
            )}
          </div>
        ) : null}
        {scheduling ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <CalendarClock className="size-4" />
            <Input type="datetime-local" value={sendAt} min={nowLocal} onChange={(e) => setSendAt(e.target.value)} aria-label="Send at" className="h-8 w-auto text-sm" />
            <span>Account time ({timezone}).</span>
            {files.length ? <span className="text-danger">Messages with files can&apos;t be scheduled yet.</span> : null}
          </div>
        ) : null}
        {templateMode ? (
          <div className="flex items-end gap-2">
            <div className="max-h-72 flex-1 overflow-y-auto">
              <TemplatePicker templates={templates} value={tpl} onChange={setTpl} manageHref={`/s/${subAccountId}/conversations/templates`} idPrefix="inbox" />
            </div>
            <Button type="submit" disabled={pending || !canSend} aria-label={scheduling ? "Schedule template" : "Send template"}>
              {pending ? <Loader2 className="animate-spin" /> : scheduling ? <CalendarClock /> : <Send />}
            </Button>
          </div>
        ) : (
        <>
        {files.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {files.map((f) => (
              <li key={f.path} className="inline-flex items-center gap-1 rounded-md bg-surface-muted px-2 py-1 text-xs">
                <Paperclip className="size-3" />
                <span className="max-w-48 truncate">{f.name}</span>
                <span className="text-muted">{size(f.size)}</span>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((x) => x.path !== f.path))} className="text-muted hover:text-ink">
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex items-end gap-2">
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} aria-label="Attach files" />
          <Button
            type="button"
            variant="secondary"
            disabled={!canAttach || uploading || files.length >= 5}
            onClick={() => fileInput.current?.click()}
            aria-label="Attach files"
            title="Attach files (up to 5, 10 MB each)"
          >
            {uploading ? <Loader2 className="animate-spin" /> : <Paperclip />}
          </Button>
          <Textarea
            ref={bodyBox}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSend) send();
            }}
            rows={2}
            enterKeyHint="enter"
            placeholder={channel === "note" ? "Only your team sees notes…" : "Write a message… (Ctrl+Enter to send)"}
            aria-label="Message"
            className="min-h-[44px] flex-1 resize-y"
          />
          <Button type="submit" disabled={pending || !canSend} aria-label={scheduling ? "Schedule" : "Send"} title={scheduling ? "Schedule" : undefined}>
            {pending ? <Loader2 className="animate-spin" /> : scheduling ? <CalendarClock /> : <Send />}
          </Button>
        </div>
        </>
        )}
      </form>
    </>
  );
}

/** AI replies: what the AI is doing in this conversation, with Stop AI / Let AI reply. */
function AiBanner({ subAccountId, c }: { subAccountId: string; c: Conv }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const on = c.aiStatus === null || c.aiStatus === "active";
  const text =
    c.aiStatus === "active" || c.aiPending ? "AI replying" : c.aiStatus === "handed_off" ? "Handed to the team" : c.aiStatus === "off" ? "AI off in this conversation" : "AI replies to new messages";
  return (
    <div className="flex items-center gap-2 border-b border-line bg-surface-muted px-4 py-1.5 text-xs text-muted">
      <span className={cn("size-1.5 rounded-full", on ? "bg-emerald-500" : "bg-zinc-400")} aria-hidden />
      <span className="flex-1">{text}</span>
      <button
        type="button"
        disabled={pending}
        className="font-medium text-accent hover:underline disabled:opacity-50"
        onClick={() =>
          start(async () => {
            const res = await setConversationAiAction(subAccountId, c.id, !on);
            if (!res.ok) toast.error(res.error);
            else router.refresh();
          })
        }
      >
        {on ? "Stop AI" : "Let AI reply"}
      </button>
    </div>
  );
}

/** "Summarise" (docs/CONVERSATIONS.md): the AI's summary in a panel; "Add as note" keeps it in the conversation. */
function SummaryButton({ subAccountId, conversationId }: { subAccountId: string; conversationId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ summary: string; nextStep: string } | null>(null);
  const [saving, startSave] = useTransition();
  const run = async () => {
    setBusy(true);
    const r = await summarizeConversationAction(subAccountId, conversationId);
    setBusy(false);
    if (!r.ok) return void toast.error(r.error);
    setResult(r.data);
  };
  const noteText = result ? `Summary (AI):\n${result.summary}${result.nextStep ? `\n\nNext step: ${result.nextStep}` : ""}` : "";
  return (
    <>
      <Button size="sm" variant="secondary" className="h-8 text-xs" disabled={busy} onClick={() => void run()} title="Sum up this conversation with your AI">
        {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {busy ? "Reading…" : "Summarise"}
      </Button>
      {result ? (
        <section role="region" aria-label="Conversation summary" className="basis-full rounded-lg border border-line bg-surface-muted p-3 text-sm max-lg:max-h-40 max-lg:overflow-y-auto">
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-medium text-ink">Summary</h3>
            <button type="button" aria-label="Close summary" className="rounded p-0.5 text-muted hover:text-ink" onClick={() => setResult(null)}>
              <X className="size-4" />
            </button>
          </div>
          <p className="mt-1 whitespace-pre-line text-ink">{result.summary}</p>
          {result.nextStep ? (
            <p className="mt-2 text-ink">
              <span className="font-medium">Next step:</span> {result.nextStep}
            </p>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            className="mt-2"
            disabled={saving}
            onClick={() =>
              startSave(async () => {
                const r = await sendMessageAction(subAccountId, conversationId, { channel: "note", body: noteText });
                if (!r.ok) return void toast.error(r.error);
                toast.success("Added as a note.");
                setResult(null);
                router.refresh();
              })
            }
          >
            Add as note
          </Button>
        </section>
      ) : null}
    </>
  );
}
