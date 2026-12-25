"use client";

import type { TierBadge as Badge } from "@asr/core";
import { presenceLabel, seenLabel, type Thread, type ThreadMessage } from "@asr/core/member-messages-view";
import { ArrowLeft, Info, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { blockAction, deleteMessageAction, editMessageAction, loadThreadAction, readThreadAction, sendMessageAction } from "../../messages/actions";
import { TierBadge } from "../tier-badge";
import { dayLabel, dayOf, iconBtn, ThreadFace } from "./bits";
import { Bubble } from "./bubble";
import { Composer } from "./composer";
import { messagesChanged, useLiveTopic } from "./live";
import { InfoPanel, ReportDialog } from "./panels";

const TYPING_MS = 4000;

function merge(cur: ThreadMessage[], next: ThreadMessage[]) {
  const map = new Map(cur.map((m) => [m.id, m]));
  for (const m of next) map.set(m.id, m);
  return [...map.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/**
 * One conversation (docs/COMMUNITY.md "Messages"): header (face, name, online or last seen, members), the messages with
 * day separators, Seen / Seen by N, typing, and the message box. Live through a content-free ping on the thread's
 * topic, then a fetch of what changed since the last one (signed session). Opening it, and new messages arriving while
 * it's on screen, mark it read. On phones it fills the screen above the keyboard, with a back button.
 */
export function ThreadView({ sub, base, initial, tiers: initialTiers, preview }: { sub: string; base: string; initial: Thread; tiers: Record<string, Badge>; preview: boolean }) {
  const router = useRouter();
  const [thread, setThread] = useState(initial);
  const [messages, setMessages] = useState(initial.messages);
  const [more, setMore] = useState(initial.more);
  const [tiers, setTiers] = useState(initialTiers);
  const [gone, setGone] = useState(false);
  const [info, setInfo] = useState(false);
  const [reply, setReply] = useState<ThreadMessage | null>(null);
  const [editing, setEditing] = useState<ThreadMessage | null>(null);
  const [reporting, setReporting] = useState<ThreadMessage | null>(null);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const after = useRef(initial.now);
  const busy = useRef(false);
  const again = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const keep = useRef<number | null>(null);
  const lastRead = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      const r = await loadThreadAction(sub, thread.id, { after: after.current });
      if (r.ok) {
        const { messages: changed, ...rest } = r.data.thread;
        setThread((t) => ({ ...t, ...rest, messages: t.messages }));
        if (changed.length) setMessages((cur) => merge(cur, changed));
        after.current = rest.now;
        // Someone who sent something stopped typing.
        if (changed.length) setTyping((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !changed.some((m) => rest.members.find((x) => x.contact_id === m.sender)?.key === k))));
      } else if (/isn't available/.test(r.error)) setGone(true);
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        void refresh();
      }
    }
  }, [sub, thread.id]);

  const onTyping = useCallback((key: string) => setTyping((cur) => ({ ...cur, [key]: Date.now() })), []);
  const { sendTyping } = useLiveTopic(thread.topic, refresh, onTyping);
  useEffect(() => {
    if (!Object.keys(typing).length) return;
    const t = setTimeout(() => setTyping((cur) => Object.fromEntries(Object.entries(cur).filter(([, at]) => Date.now() - at < TYPING_MS))), 1000);
    return () => clearTimeout(t);
  }, [typing]);

  // Read: on opening, and when someone else's message arrives while the tab is visible.
  const newest = useMemo(() => [...messages].reverse().find((m) => !m.mine && m.kind !== "system"), [messages]);
  useEffect(() => {
    if (preview || !newest || document.visibilityState !== "visible" || lastRead.current === newest.id) return;
    if (thread.last_read_at && Date.parse(thread.last_read_at) >= Date.parse(newest.at)) return;
    const opening = lastRead.current === null;
    lastRead.current = newest.id;
    void readThreadAction(sub, thread.id).then(() => {
      messagesChanged();
      // The sidebar's Messages count (once: while it's open, this conversation doesn't add to it).
      if (opening) router.refresh();
    });
  }, [newest, preview, sub, thread.id, thread.last_read_at, router]);

  // Scroll: to the bottom on opening and on new messages while at the bottom; kept in place when older ones load.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (keep.current !== null) {
      el.scrollTop = el.scrollHeight - keep.current;
      keep.current = null;
    } else if (stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, typing]);

  async function older() {
    const first = messages[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    const r = await loadThreadAction(sub, thread.id, { before: first.at });
    setLoadingOlder(false);
    if (!r.ok) return toast.error(r.error);
    keep.current = (list.current?.scrollHeight ?? 0) - (list.current?.scrollTop ?? 0);
    setMore(r.data.thread.more);
    setMessages((cur) => merge(cur, r.data.thread.messages));
  }

  const byId = useMemo(() => new Map(thread.members.map((m) => [m.contact_id, m])), [thread.members]);
  const byKey = useMemo(() => new Map(thread.members.map((m) => [m.key, m])), [thread.members]);
  const seen = seenLabel({ kind: thread.kind, members: thread.members, messages });
  const other = thread.other ? byId.get(thread.other) : undefined;
  const presence = other ? presenceLabel(other.last_active_at) : null;
  const group = thread.kind === "group";
  const whoTyping = Object.keys(typing)
    .map((k) => byKey.get(k))
    .filter((m) => m && !m.me && !m.blocked);
  const typingText = !whoTyping.length ? null : group ? `${whoTyping.map((m) => m!.name.split(" ")[0]).join(", ")} ${whoTyping.length > 1 ? "are" : "is"} typing…` : "typing…";

  const send = async ({ body, uploads }: { body: string; uploads: { path: string; name: string; kind: "image" | "file" | "voice"; durationMs?: number | null }[] }) => {
    stick.current = true;
    const r = await sendMessageAction(sub, { threadId: thread.id, body, replyTo: reply?.id ?? null, uploads });
    if (!r.ok) {
      toast.error(r.error);
      return false;
    }
    setReply(null);
    void refresh();
    messagesChanged();
    return true;
  };
  const saveEdit = async (body: string) => {
    if (!editing) return false;
    const r = await editMessageAction(sub, editing.id, body);
    if (!r.ok) {
      toast.error(r.error);
      return false;
    }
    setEditing(null);
    void refresh();
    return true;
  };
  const actions = {
    onReply: (m: ThreadMessage) => {
      setEditing(null);
      setReply(m);
    },
    onEdit: (m: ThreadMessage) => {
      setReply(null);
      setEditing(m);
    },
    onDelete: async (m: ThreadMessage) => {
      if (!confirm("Delete this message for everyone?")) return;
      const r = await deleteMessageAction(sub, m.id);
      if (!r.ok) return void toast.error(r.error);
      void refresh();
      messagesChanged();
    },
    onReport: (m: ThreadMessage) => setReporting(m),
  };

  const subtitle = group ? `${thread.members.length} members` : thread.why_not === "other_gone" ? "Not in the community any more" : presence?.label;

  if (gone)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="font-semibold">This conversation isn&apos;t available any more.</p>
        <Link href={`${base}/messages`} className="text-sm font-medium text-[var(--link)] hover:underline">
          Back to Messages
        </Link>
      </div>
    );

  return (
    <section
      aria-label={`Conversation with ${thread.title}`}
      data-thread={thread.title}
      className={`fixed inset-0 z-40 flex flex-col bg-[var(--bg)] pt-[env(safe-area-inset-top)] lg:relative lg:inset-auto lg:z-auto lg:h-full lg:overflow-hidden lg:rounded-[var(--radius-card,16px)] lg:border lg:border-[var(--border)] lg:bg-[var(--surface)] lg:pt-0 ${info ? "lg:pr-80" : ""}`}
    >
      <header className="flex h-16 shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-1.5 sm:px-3">
        <Link href={`${base}/messages`} scroll={false} aria-label="Back to Messages" className={`${iconBtn} lg:hidden`} data-thread-back>
          <ArrowLeft className="size-5" aria-hidden="true" />
        </Link>
        <button type="button" onClick={() => setInfo(true)} className="flex min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-control,12px)] py-1 pr-2 text-left hover:bg-[var(--surface-alt)]">
          <ThreadFace thread={{ ...thread, avatar_url: other?.avatar_url, faces: thread.members.filter((m) => !m.me).slice(0, 2) }} base={base} online={!!presence?.online && thread.why_not !== "other_gone"} />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5">
              <span className="truncate font-semibold">{thread.title}</span>
              {other ? <TierBadge badge={tiers[other.contact_id]} /> : null}
            </span>
            {typingText ? (
              <span className="block truncate text-[13px] font-medium text-[var(--primary-ink)]">{typingText}</span>
            ) : subtitle ? (
              <span className={`block truncate text-[13px] ${presence?.online ? "text-[var(--success)]" : "text-[var(--muted)]"}`} data-presence>
                {subtitle}
              </span>
            ) : null}
          </span>
        </button>
        <button type="button" onClick={() => setInfo(true)} aria-label="Conversation info" className={iconBtn} data-thread-info-button>
          <Info className="size-5" aria-hidden="true" />
        </button>
      </header>

      <div
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-3"
        aria-live="polite"
        aria-relevant="additions"
      >
        {more ? (
          <div className="flex justify-center pb-2">
            <button type="button" onClick={older} disabled={loadingOlder} className="inline-flex h-11 items-center gap-2 rounded-full px-4 text-sm font-medium text-[var(--link)] hover:bg-[var(--surface-alt)] lg:h-9">
              {loadingOlder ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null} Earlier messages
            </button>
          </div>
        ) : null}
        {!messages.length ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
            <ThreadFace thread={{ ...thread, avatar_url: other?.avatar_url }} base={base} size="xl" />
            <p className="mt-2 font-semibold">{thread.title}</p>
            <p className="text-sm text-[var(--muted)]">{group ? "Say hello to the group." : `Say hello to ${thread.title.split(" ")[0]}.`}</p>
          </div>
        ) : null}
        <ol aria-label="Messages">
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay = !prev || dayOf(prev.at) !== dayOf(m.at);
            const first = newDay || !prev || prev.sender !== m.sender || prev.kind === "system" || Date.parse(m.at) - Date.parse(prev.at) > 5 * 60_000;
            return (
              <FragmentRow key={m.id} day={newDay ? dayLabel(m.at) : null}>
                <Bubble
                  m={m}
                  base={base}
                  group={group}
                  sender={byId.get(m.sender)}
                  first={first}
                  seen={seen?.messageId === m.id ? seen.label : null}
                  canSend={thread.can_send && !preview}
                  actions={actions}
                />
              </FragmentRow>
            );
          })}
        </ol>
      </div>

      {preview ? (
        <p className="border-t border-[var(--border)] bg-[var(--surface)] p-4 text-center text-sm text-[var(--muted)]">You&apos;re previewing as this member, so you can read but not send.</p>
      ) : thread.can_send ? (
        <Composer
          sub={sub}
          placeholder={group ? `Message ${thread.title}` : `Message ${thread.title.split(" ")[0]}`}
          onSend={send}
          onTyping={() => sendTyping(thread.my_key)}
          reply={reply}
          replyName={reply ? byId.get(reply.sender)?.name : undefined}
          onCancelReply={() => setReply(null)}
          editing={editing}
          onCancelEdit={() => setEditing(null)}
          onSaveEdit={saveEdit}
        />
      ) : (
        <CantSend sub={sub} thread={thread} name={other?.name ?? thread.title} onChanged={refresh} />
      )}

      {info ? <InfoPanel sub={sub} base={base} thread={thread} tiers={tiers} onClose={() => setInfo(false)} onChanged={() => void refresh().then(() => loadThreadAction(sub, thread.id, { tiers: true }).then((r) => r.ok && r.data.tiers && setTiers(r.data.tiers)))} /> : null}
      {reporting ? <ReportDialog sub={sub} threadId={thread.id} message={{ id: reporting.id, body: reporting.body }} onClose={() => setReporting(null)} /> : null}
    </section>
  );
}

function FragmentRow({ day, children }: { day: string | null; children: React.ReactNode }) {
  return (
    <>
      {day ? (
        <li role="separator" className="my-3 flex items-center gap-3 px-6 text-[13px] font-medium text-[var(--muted)]" suppressHydrationWarning>
          <span className="h-px flex-1 bg-[var(--border)]" />
          {day}
          <span className="h-px flex-1 bg-[var(--border)]" />
        </li>
      ) : null}
      {children}
    </>
  );
}

/** Why the box is gone: lost access (read, don't send), blocked either way, or the other member left. */
function CantSend({ sub, thread, name, onChanged }: { sub: string; thread: Thread; name: string; onChanged: () => void }) {
  const first = name.split(" ")[0];
  const text =
    thread.why_not === "no_access"
      ? "You no longer have access to this community, so you can read this conversation but not reply."
      : thread.why_not === "blocked_by_me"
        ? `You blocked ${first}.`
        : thread.why_not === "other_gone"
          ? `${first} isn't in the community any more.`
          : `You can't message ${first}.`;
  return (
    <div data-cant-send={thread.why_not ?? ""} className="flex flex-wrap items-center justify-center gap-3 border-t border-[var(--border)] bg-[var(--surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-center text-sm text-[var(--muted)]">
      <span>{text}</span>
      {thread.why_not === "blocked_by_me" && thread.other ? (
        <button
          type="button"
          className="inline-flex h-11 items-center rounded-[var(--radius-control,12px)] border border-[var(--border)] px-4 font-medium text-[var(--text)] hover:bg-[var(--surface-alt)]"
          onClick={async () => {
            const r = await blockAction(sub, thread.other!, false);
            if (!r.ok) return void toast.error(r.error);
            onChanged();
          }}
        >
          Unblock
        </button>
      ) : null}
    </div>
  );
}
