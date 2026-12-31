"use client";

import { onlyEmojis, typedChatFormat } from "@asr/core/chat-format";
import { describeCall } from "@asr/core/comm-calls-client";
import type { CommCards } from "@asr/core/comm-cards-client";
import { commOnline, commTick, firstUnread, isMyTeamKind, isTeamDmKind, pickCommTopic, withReaction, type CommCallEvent, type CommConversation, type CommMessage, type CommPerson, type CommQuote, type CommTopic } from "@asr/core/comm-hub-client";
import { Archive, ArrowRightLeft, BellOff, Bell, Copy, Hash, Info, MessageSquareReply, MoreHorizontal, Pencil, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Plus, Reply, Trash2, Users, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Avatar, Button, cn, Input } from "@/components/ui";
import { Dialog, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator, type MenuPoint } from "@/components/ui/overlay";
import { SHOWING_EVENT } from "@/lib/native-bridge";
import {
  archiveCommTopicAction,
  createCommTopicAction,
  deleteCommMessageAction,
  editCommMessageAction,
  moveCommMessageAction,
  reactToMessageAction,
  renameCommTopicAction,
  setCommMutedAction,
} from "./actions";
import { commRead } from "./browser-rpc";
import { FormatBar, markBox, markOfKey } from "./format-bar";
import { Composer } from "./composer";
import { MessageInfoDialog } from "./message-info";
import { SwipeArrow, TouchMenu, useMessageTouch } from "./message-touch";
import { PresenceDot, SeenLabel, useCommPresence, useNow } from "./presence";
import { QuickReactions, ReactionPicker, Reactions, type ReactFn } from "./reactions";
import { useKeepAtBottom } from "@/lib/chat-viewport";
import { markCommRailRead, refreshCommRail } from "./rail-refresh";
import { PersonMenu } from "./person-menu";
import { CommPaneContext, dayKey, dayLabel, Formatted, MessageBubble, MessageFiles, MessageMeta, MessageText, QuoteBlock, SIDES, timeOf, useCommExtensions, type CommPane } from "./message-parts";
import { useCommFeed, type CommThread } from "./use-comm-feed";

export type ChatPaneInitial = {
  conversation: CommConversation;
  topicId: string;
  messages: CommMessage[];
  more: boolean;
  threadId: string | null;
  thread: CommThread | null;
  now: string;
  /** The chat's tickets and meetings (the cards under their messages). */
  cards?: CommCards;
};

/** Dates, "unread messages" and system lines, on the chat's background. */
const PILL = "inline-block max-w-full rounded-full bg-chat-pill px-3 py-1 text-xs font-medium text-bubble-meta shadow-sm";
const unreadLabel = (n: number) => `${n} unread ${n === 1 ? "message" : "messages"}`;

/** Read in this tab, by topic: a page the router kept, or a mark still on its way, doesn't bring "unread messages" back. */
const readHere = new Map<string, string>();
function readUpTo(conv: CommConversation, topicId: string, me: string) {
  const [saved, here] = [conv.reads[topicId]?.[me], readHere.get(topicId)];
  return here && (!saved || Date.parse(here) > Date.parse(saved)) ? here : saved;
}

/** Keeps `topic` and `thread` in the address without a reload (back and links keep working). */
function writeUrl(topicId: string, threadId: string | null) {
  const url = new URL(window.location.href);
  if (url.searchParams.get("topic") === topicId && url.searchParams.get("thread") === threadId) return;
  url.searchParams.set("topic", topicId);
  if (threadId) url.searchParams.set("thread", threadId);
  else url.searchParams.delete("thread");
  window.history.replaceState(window.history.state, "", url);
}

/** Highlights a message for a moment (a "View chat message" link: `?m=<id>`, or a tapped quote, which glides there). */
function flash(el: Element, smooth = false) {
  el.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
  el.classList.add("comm-flash");
  setTimeout(() => el.classList.remove("comm-flash"), 2_500);
}

/**
 * One conversation (docs/COMM-HUB.md): its topics, messages, threads and composer, live. Used by the agency's Client
 * Hub and the client's Team Chat; what each person may do comes from the database (canManageTopics, isOperator).
 * `clientView` (the client's Team Chat page) shows the client's view to everyone, the agency's team included: no move
 * notes, no "Moved from", no topic or move controls (those are in the Client Hub).
 */
export function ChatPane({ agencyId, me, initial, title, subtitle, back, tabs, menu, actions, team, clientView = false }: {
  agencyId: string;
  me: string;
  initial: ChatPaneInitial;
  title: ReactNode;
  subtitle?: ReactNode;
  back?: ReactNode;
  tabs?: ReactNode;
  /** Extra items for the ⋯ menu (server-rendered links such as Team notes). */
  menu?: ReactNode;
  /** Server-rendered header buttons (a client's project stage and "+ New project"). */
  actions?: ReactNode;
  /** An internal workspace's My Team menu, in place of the list of people. */
  team?: ReactNode;
  clientView?: boolean;
}) {
  const feed = useCommFeed(initial, { clientView, me });
  const { conversation: feedConv, messages: feedMessages, topicId, thread, threadId } = feed;
  const conv = useMemo(() => (clientView ? { ...feedConv, canManageTopics: false, isOperator: false } : feedConv), [feedConv, clientView]);
  const messages = useMemo(() => (clientView ? feedMessages.filter((m) => m.kind === "user" || m.systemEvent?.type === "call").map((m) => (m.movedFromName ? { ...m, movedFromName: null } : m)) : feedMessages), [feedMessages, clientView]);
  const ext = useCommExtensions();
  const topic = conv.topics.find((t) => t.id === topicId) ?? pickCommTopic(conv)!;
  const people = conv.people;
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const [moving, setMoving] = useState<CommMessage | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The message being quoted in the box, and the one whose "Message info" is open. */
  const [replyTo, setReplyTo] = useState<CommMessage | null>(null);
  const [infoOf, setInfoOf] = useState<CommMessage | null>(null);
  /** What was unread when this topic was opened: it stays marked until the person writes or opens another. */
  const [unread, setUnread] = useState(() => firstUnread(initial.messages, me, readUpTo(initial.conversation, initial.topicId, me)));
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const isDm = isTeamDmKind(conv.kind);
  const myTeam = isMyTeamKind(conv.kind);
  // A My team channel without topics of its own goes by its own name.
  const single = conv.kind === "account_group" && conv.topics.filter((t) => !t.archived).length < 2;
  const place = single ? conv.name : topic.name;
  const refresh = feed.refresh;
  const pane = useMemo<CommPane>(() => ({ conversation: conv, topicId, me, clientView, cards: feed.cards, putCards: feed.putCards, refresh, notify: setNotice }), [conv, topicId, me, clientView, feed.cards, feed.putCards, refresh]);

  // `?m=<id>` (a ticket's "View chat message"): scroll to the message and highlight it, loading earlier pages until
  // it's there (up to 10). A reply opens in its thread (the page opened it from `?thread=`).
  const jumpPage = useRef(-1);
  const asked = useSearchParams().get("m");
  // A tapped quote goes the same way (`quote`: only in the chat itself, not in the thread beside it).
  const [jump, setJump] = useState<{ id: string; tries: number; quote?: boolean } | null>(null);
  useEffect(() => {
    if (asked) setJump({ id: asked, tries: 0 });
  }, [asked]);
  useEffect(() => {
    if (!jump) return;
    const found = [...(jump.quote ? (list.current ?? document) : document).querySelectorAll(`[data-message-id="${CSS.escape(jump.id)}"]`)].at(-1);
    const done = () => {
      setJump(null);
      const url = new URL(window.location.href);
      url.searchParams.delete("m");
      window.history.replaceState(window.history.state, "", url);
    };
    if (found) {
      stick.current = false;
      flash(found, jump.quote && !jump.tries);
      done();
    } else if (feed.more && jump.tries < 10) {
      if (jumpPage.current === messages.length) return; // the earlier page is still on its way
      jumpPage.current = messages.length;
      stick.current = false;
      setJump({ ...jump, tries: jump.tries + 1 });
      void feed.loadEarlier();
    } else if (jump.quote) {
      if (!messages.length) return; // its topic is still opening
      setNotice("That message is too far back to jump to.");
      done();
    } else if (!threadId || thread) {
      done();
    }
  }, [jump, messages, thread, threadId, feed.more, feed.loadEarlier]);

  // Read while looking: on open, whenever new messages arrive in the open topic, and on coming back to the tab. The
  // Client Hub's list drops this chat's unread badge at once (to what's left in its other topics), then reads itself
  // again once the read is saved.
  const newest = messages.at(-1)?.id;
  const newestAt = messages.at(-1)?.createdAt;
  const convId = conv.id;
  const othersUnread = conv.topics.reduce((n, t) => (t.id === topicId ? n : n + t.unread), 0);
  const left = useRef(othersUnread);
  left.current = othersUnread;
  useEffect(() => {
    const read = () => {
      if (document.visibilityState !== "visible") return;
      if (newestAt) readHere.set(topicId, newestAt);
      const detail = { conversationId: convId, left: left.current };
      markCommRailRead({ ...detail, saved: false });
      void commRead(me, topicId).then(() => markCommRailRead({ ...detail, saved: true }));
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [me, convId, topicId, newest, newestAt]);
  // Online and last seen: a heartbeat every 60 s while the chat is open and visible (presence.tsx). Pushes don't depend
  // on it: every device gets them, and each one skips what it's showing.
  useCommPresence(me, agencyId, topicId, feed.seen);
  // A chat or DM push arrived on this device: the service worker asks which topic this window shows, and skips the
  // notification only when it's this one and the window is visible and focused (public/sw.js).
  // The ASR CRM phone app asks the same (native-bridge.ts).
  useEffect(() => {
    const onApp = (e: Event) => {
      if ((e as CustomEvent<{ topic?: unknown }>).detail?.topic === topicId && document.visibilityState === "visible") e.preventDefault();
    };
    window.addEventListener(SHOWING_EVENT, onApp);
    return () => window.removeEventListener(SHOWING_EVENT, onApp);
  }, [topicId]);
  useEffect(() => {
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    if (!sw) return;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string } | null;
      if (!d || d.type !== "asr-showing-topic") return;
      e.ports[0]?.postMessage({ topic: topicId, visible: document.visibilityState === "visible", focused: document.hasFocus() });
    };
    sw.addEventListener("message", onMessage);
    sw.startMessages?.();
    return () => sw.removeEventListener("message", onMessage);
  }, [topicId]);
  useKeepAtBottom(list);
  // Stay at the bottom while the person is there.
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, topicId]);

  // The address follows what's open (a topic switch closes the thread first; a thread that's gone closes too).
  useEffect(() => {
    writeUrl(topicId, threadId);
  }, [topicId, threadId]);
  // And what's open follows the address: a link to another topic or thread of this chat (a tapped notification, the
  // phone's Back) brings its page, but this pane stays mounted with what it had. Only when the page is the one for the
  // address: after a switch in here (written above) the page is still the old topic's.
  const shown = useRef({ topicId, threadId });
  shown.current = { topicId, threadId };
  const show = feed.show;
  useEffect(() => {
    const at = new URL(window.location.href).searchParams;
    if (at.get("topic") !== initial.topicId || at.get("thread") !== initial.threadId) return;
    if (shown.current.topicId === initial.topicId && shown.current.threadId === initial.threadId) return;
    setMoving(null);
    setReplyTo(null);
    stick.current = true;
    setUnread(firstUnread(initial.messages, me, readUpTo(initial.conversation, initial.topicId, me)));
    show(initial);
  }, [initial, show, me]);

  const run = async (p: Promise<{ ok?: boolean; error?: string }>) => {
    const r = await p;
    if (!r.ok) setNotice(r.error ?? "That didn't work.");
    else setNotice(null);
    await feed.refresh();
    if (r.ok) refreshCommRail();
    return !!r.ok;
  };
  /** Deletes at once on screen; the message comes back if the server refuses. */
  const remove = async (m: CommMessage) => {
    feed.patchMessage(m.id, { deleted: true });
    const r = await deleteCommMessageAction(m.id);
    if (!r.ok) {
      feed.patchMessage(m.id, { deleted: false });
      setNotice(r.error ?? "That didn't delete. Please try again.");
    } else {
      setNotice(null);
      refreshCommRail();
    }
    void feed.refresh();
  };
  /** Adds or takes back an emoji: at once on screen, and back again if the server refuses. */
  const react: ReactFn = async (m, emoji, on) => {
    feed.patchMessage(m.id, { reactions: withReaction(m.reactions, emoji, me, on) });
    const r = await reactToMessageAction(m.id, emoji, on);
    if (!r.ok) {
      feed.patchMessage(m.id, { reactions: m.reactions });
      setNotice(r.error ?? "That didn't work.");
    }
    void feed.refresh();
  };
  /** The composer's three steps: the "Sending…" copy, the saved message in its place, or the copy taken out. */
  const sending = {
    onPending: (m: CommMessage) => {
      if (!m.parentId) {
        stick.current = true;
        setUnread(null);
      }
      feed.putMessages([m]);
    },
    onSent: (pendingId: string, saved: CommMessage) => {
      feed.putMessages([saved], [pendingId]);
      void feed.refresh();
      refreshCommRail();
    },
    onFailed: (pendingId: string) => feed.putMessages([], [pendingId]),
  };
  const openTopic = (id: string) => {
    if (id === topicId && !threadId) return;
    setMoving(null);
    setReplyTo(null);
    setUnread(null);
    // Its mark as it is now: opening it reads it.
    const mark = readUpTo(conv, id, me);
    void feed.openTopic(id).then((page) => page && setUnread(firstUnread(page, me, mark)));
    stick.current = true;
  };
  const openThread = (id: string | null) => void feed.openThread(id);
  /** A tapped quote: to the original, in its own topic when it was moved. */
  const openQuote = (q: CommQuote) => {
    if (q.topicId !== topicId) {
      if (!conv.topics.some((t) => t.id === q.topicId)) return setNotice("That message was moved to an archived topic.");
      openTopic(q.topicId);
    }
    jumpPage.current = -1;
    setJump({ id: q.id, tries: 0, quote: true });
  };
  const canReply = conv.canPost && !topic.archived;

  const days = useMemo(() => {
    const list: { key: string; messages: { m: CommMessage; prev: CommMessage | undefined }[] }[] = [];
    messages.forEach((m, i) => {
      const key = dayKey(m.createdAt);
      if (list.at(-1)?.key !== key) list.push({ key, messages: [] });
      list.at(-1)!.messages.push({ m, prev: messages[i - 1] });
    });
    return list;
  }, [messages]);

  const typingNames = feed.typing.filter((u) => u !== me).map((u) => byId.get(u)?.name.split(" ")[0] ?? "Someone");
  const now = useNow();
  const online = people.filter((p) => p.current && p.id !== me && (now === null ? p.online : commOnline(p.last_seen_at, now))).length;
  // One-to-one: the other person's Online / Last seen under their name.
  const other = conv.otherUserId ? byId.get(conv.otherUserId) : undefined;

  return (
    <CommPaneContext.Provider value={pane}>
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={typeof title === "string" ? title : "Chat"} data-comm-conversation={conv.id}>
      <header className="flex min-w-0 items-center gap-1 border-b border-line px-2 py-1.5 sm:gap-2 sm:px-4">
        {back}
        {other ? <span aria-hidden className="mr-1 shrink-0 max-[359px]:hidden"><Avatar name={other.name} size="md" /></span> : null}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] leading-5 font-semibold text-ink">{title}</h2>
          {other || subtitle ? (
            <p className="truncate text-xs text-muted">
              {other && now !== null ? <span data-dm-seen><SeenLabel lastSeenAt={other.last_seen_at} now={now} className="font-medium" />{subtitle ? " · " : null}</span> : null}
              {subtitle ? <span>{subtitle}</span> : null}
            </p>
          ) : null}
        </div>
        {/* On a phone the buttons are icons without boxes, so the name has room. */}
        <div data-comm-slot="header-actions" className="flex shrink-0 items-center gap-1 max-sm:gap-0 max-sm:[&_button]:border-transparent max-sm:[&_button]:px-2 max-sm:[&_button]:shadow-none">
          {actions}
          {ext.headerActions}
        </div>
        {team ?? <PeopleButton people={people} me={me} online={online} now={now} />}
        <DropdownMenu trigger={<button type="button" className="shrink-0 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="More"><MoreHorizontal className="size-4" /></button>}>
          <DropdownItem onSelect={() => void run(setCommMutedAction(conv.id, !conv.muted))}>
            {conv.muted ? <Bell /> : <BellOff />} {conv.muted ? "Unmute notifications" : "Mute notifications"}
          </DropdownItem>
          {menu}
          <div data-comm-slot="menu">{ext.menuItems}</div>
        </DropdownMenu>
      </header>
      {tabs}
      {ext.banner}
      {!isDm && !(single && !conv.canManageTopics) ? <TopicBar conv={conv} topicId={topicId} onOpen={openTopic} run={run} /> : null}
      {notice ? (
        <p role="alert" className="flex items-center justify-between gap-2 border-b border-danger/20 bg-danger/5 px-4 py-2 text-sm text-danger">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X className="size-4" /></button>
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col bg-chat">
          <div
            ref={list}
            className="min-h-0 flex-1 scroll-pt-10 overflow-y-auto overscroll-contain"
            onScroll={(e) => {
              const el = e.currentTarget;
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            aria-live="polite"
            data-testid="comm-messages"
          >
            <div className="py-2">
              {feed.more ? (
                <div className="py-1 text-center">
                  <button type="button" onClick={() => void feed.loadEarlier()} className={cn(PILL, "hover:text-ink")}>Load earlier messages</button>
                </div>
              ) : null}
              {!messages.length ? (
                <p className="py-12 text-center"><span className={PILL}>{isDm ? "No messages yet. Say hello." : `This is the start of #${place}.`}</span></p>
              ) : null}
              {days.map((day) => (
                // A box per day, so its date stays on top while its messages scroll past, and the next one pushes it away.
                // Its row is as wide as the list and in the canvas' colour: messages go under the row, never behind the date.
                <div key={day.key} data-comm-day={day.key}>
                  <div className="pointer-events-none sticky top-0 z-[5] bg-chat py-1.5 text-center" suppressHydrationWarning data-comm-date><span className={PILL}>{dayLabel(day.messages[0]!.m.createdAt)}</span></div>
                  <div className={SIDES}>
                    {day.messages.map(({ m, prev }) => (
                      <Fragment key={m.id}>
                        {unread?.id === m.id ? (
                          <div role="separator" aria-label={unreadLabel(unread.count)} className="my-2 rounded-full bg-ink/5 py-1 text-center" data-comm-unread><span className={PILL}>{unreadLabel(unread.count)}</span></div>
                        ) : null}
                        <MessageRow m={m} grouped={unread?.id !== m.id && !m.parentId && follows(prev, m)} me={me} conv={conv} person={m.authorId ? byId.get(m.authorId) : undefined} people={people} onThread={() => openThread(m.parentId ?? m.id)} onMove={() => setMoving(m)} onOpenTopic={openTopic} onDelete={remove} run={run} byId={byId} onReact={conv.canPost ? react : undefined} onReply={canReply ? () => setReplyTo(m) : undefined} onInfo={() => setInfoOf(m)} onQuote={openQuote} />
                      </Fragment>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <p className={cn(SIDES, "h-5 shrink-0 truncate text-xs text-bubble-meta")} aria-live="polite">
            {typingNames.length ? `${typingNames.slice(0, 2).join(" and ")}${typingNames.length > 2 ? " and others" : ""} ${typingNames.length > 1 ? "are" : "is"} typing…` : ""}
          </p>
          <Composer
            key={topicId}
            topicId={topicId}
            topicName={topic.name}
            people={people}
            me={me}
            placeholder={isDm ? `Message ${conv.name}` : `Message #${place}`}
            disabled={!conv.canPost ? "This chat is archived." : topic.archived ? "This topic is archived." : null}
            replyTo={replyTo}
            onReplyTo={setReplyTo}
            {...sending}
          />
        </div>
        {threadId ? (
          <ThreadPanel key={threadId} thread={thread} conv={conv} me={me} topicName={place} topicId={topicId} people={people} byId={byId} onClose={() => openThread(null)} sending={sending} onDelete={remove} run={run} onReact={conv.canPost ? react : undefined} onInfo={setInfoOf} onQuote={openQuote} />
        ) : null}
      </div>
      {infoOf ? <MessageInfoDialog m={infoOf} conv={conv} onClose={() => setInfoOf(null)} /> : null}
      {moving ? <MoveDialog myTeam={myTeam} message={moving} topics={conv.topics.filter((t) => t.id !== topicId && !t.archived)} onClose={() => setMoving(null)} run={run} /> : null}
    </section>
    </CommPaneContext.Provider>
  );
}

function TopicBar({ conv, topicId, onOpen, run }: { conv: CommConversation; topicId: string; onOpen: (id: string) => void; run: (p: Promise<{ ok?: boolean; error?: string }>) => Promise<boolean> }) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<CommTopic | null>(null);
  const [name, setName] = useState("");
  const current = conv.topics.find((t) => t.id === topicId);
  return (
    <div className="flex items-center gap-1 border-b border-line px-2 py-1.5 sm:px-3">
      <nav aria-label="Topics" className="no-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto">
        {conv.topics.filter((t) => !t.archived || t.id === topicId).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onOpen(t.id)}
            aria-current={t.id === topicId ? "page" : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-sm whitespace-nowrap",
              t.id === topicId ? "bg-brand-soft font-medium text-brand" : "text-muted hover:bg-surface-muted hover:text-ink",
            )}
          >
            <Hash className="size-3.5" />
            {t.name}
            {t.unread && t.id !== topicId ? <span className="rounded-full bg-brand px-1.5 text-[11px] leading-4 font-semibold text-on-brand">{t.unread}</span> : null}
          </button>
        ))}
      </nav>
      {conv.canManageTopics ? (
        <>
          <button type="button" onClick={() => (setName(""), setAdding(true))} className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-sm text-muted hover:bg-surface-muted hover:text-ink" aria-label="New topic">
            <Plus className="size-3.5" /> <span className="hidden sm:inline">Topic</span>
          </button>
          {current && !current.isDefault ? (
            <DropdownMenu trigger={<button type="button" className="rounded-full p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`#${current.name} options`}><MoreHorizontal className="size-4" /></button>}>
              <DropdownItem onSelect={() => (setName(current.name), setRenaming(current))}><Pencil /> Rename #{current.name}</DropdownItem>
              <DropdownItem onSelect={() => void run(archiveCommTopicAction(current.id, !current.archived))}>
                <Archive /> {current.archived ? "Bring back" : "Archive"} #{current.name}
              </DropdownItem>
            </DropdownMenu>
          ) : null}
        </>
      ) : null}
      <Dialog open={adding || !!renaming} onOpenChange={(o) => (o ? null : (setAdding(false), setRenaming(null)))} title={renaming ? `Rename #${renaming.name}` : "New topic"} description={conv.kind === "client" ? "Topics keep a client's conversations apart (for example Ads, Website, Billing). The client sees them too." : undefined}>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (renaming) {
              if (await run(renameCommTopicAction(renaming.id, name))) setRenaming(null);
              return;
            }
            const r = await createCommTopicAction(conv.id, name);
            if (r.ok) {
              setAdding(false);
              onOpen(r.data);
            }
            await run(Promise.resolve(r.ok ? { ok: true } : r));
          }}
        >
          <label className="block text-sm font-medium text-ink">
            Name
            <span className="mt-1 flex items-center gap-1">
              <Hash className="size-4 text-muted" />
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required autoFocus placeholder="Ads" />
            </span>
          </label>
          <div className="flex justify-end">
            <Button type="submit">{renaming ? "Save" : "Add topic"}</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

/** A finished call in # General: who called whom, how it ended or how long it lasted, and Call back. */
function CallLine({ e, at, me, callBack }: { e: CommCallEvent; at: string; me: string; callBack: (() => void) | null }) {
  const d = describeCall({ status: e.status, caller: { id: e.caller, name: e.caller_name }, callee: { id: e.callee, name: e.callee_name }, durationS: e.duration_s }, me);
  const Icon = d.missed ? PhoneMissed : d.outgoing ? PhoneOutgoing : e.status === "ended" ? PhoneIncoming : Phone;
  return (
    <div className="my-1.5 flex justify-center" data-call-line={e.status}>
      <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-2xl bg-bubble-other px-3 py-1.5 text-xs shadow-xs">
        <Icon className={cn("size-3.5 shrink-0", d.missed ? "text-danger" : "text-bubble-meta")} aria-hidden />
        <span className={cn("font-medium", d.missed ? "text-danger" : "text-ink")}>{d.title}</span>
        <span className="text-bubble-meta">· {d.detail}</span>
        <time dateTime={at} className="text-bubble-meta">· {timeOf(at)}</time>
        {callBack ? (
          <button type="button" onClick={callBack} className="inline-flex items-center gap-1 font-medium text-bubble-link hover:underline" data-call-back>
            <Phone className="size-3" /> Call back
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A message's buttons: beside its bubble, or a small bar over its top (a narrow window, the thread panel). */
const ACTION = "rounded-full p-1.5 text-bubble-meta hover:bg-ink/10 hover:text-ink";
// Under a message with emojis on it they start lower, inside their own bubble: higher up they'd lie over those emojis.
const OVER = "-top-6 [article:has([data-reaction])+article_&]:top-0 rounded-full border border-line bg-bubble-other px-0.5 shadow-sm";
const OVER_NARROW = "max-lg:-top-6 max-lg:[article:has([data-reaction])+article_&]:top-0 max-lg:rounded-full max-lg:border max-lg:border-line max-lg:bg-bubble-other max-lg:px-0.5 max-lg:shadow-sm";

/** Sent by the same person within 5 minutes of the one before, the same day: no picture and name again. */
const follows = (prev: CommMessage | undefined, m: CommMessage) =>
  !!prev && prev.kind === "user" && m.kind === "user" && prev.authorId === m.authorId && dayKey(prev.createdAt) === dayKey(m.createdAt) && Date.parse(m.createdAt) - Date.parse(prev.createdAt) < 5 * 60_000;

function MessageRow({ m, grouped, panel = false, me, conv, person, people, onThread, onMove, onOpenTopic, onDelete, run, byId, onReact, onReply, onInfo, onQuote }: {
  m: CommMessage;
  grouped: boolean;
  /** In the thread's narrow panel: its buttons lie over the bubble's top, not beside it. */
  panel?: boolean;
  me: string;
  conv: CommConversation;
  person: CommPerson | undefined;
  people: CommPerson[];
  onThread: () => void;
  onMove: () => void;
  onOpenTopic: (id: string) => void;
  onDelete: (m: CommMessage) => void;
  run: (p: Promise<{ ok?: boolean; error?: string }>) => Promise<boolean>;
  byId: Map<string, CommPerson>;
  /** Absent where the person can't post (an archived chat): the emojis still show. */
  onReact?: ReactFn;
  /** Quotes it in the box: in the chat itself, not in a thread. */
  onReply?: () => void;
  /** "Message info" on your own message. */
  onInfo: () => void;
  /** Goes to the message it quotes. */
  onQuote: (q: CommQuote) => void;
}) {
  const ext = useCommExtensions();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const editBox = useRef<HTMLTextAreaElement>(null);
  const [touchAt, setTouchAt] = useState<MenuPoint | null>(null);
  const live = m.kind === "user" && !m.deleted && !m.pending && !editing;
  const touch = useMessageTouch({ onHold: live ? setTouchAt : null, onSwipe: live && onReply ? onReply : null });
  if (m.kind === "system" && m.systemEvent?.type === "moved") {
    const e = m.systemEvent;
    return (
      <p className={cn(PILL, "mx-auto my-1.5 flex w-fit flex-wrap items-center justify-center gap-x-1.5 rounded-2xl")} data-testid="comm-moved">
        <ArrowRightLeft className="size-3.5" />
        {e.by_name} moved a message to
        <button type="button" onClick={() => onOpenTopic(e.to_topic)} className="font-medium text-bubble-link hover:underline">#{e.to_name}</button>
        <span>· {timeOf(m.createdAt)}</span>
      </p>
    );
  }
  if (m.kind === "system" && m.systemEvent?.type === "call") return <CallLine e={m.systemEvent} at={m.createdAt} me={me} callBack={ext.callBack?.(m.systemEvent) ?? null} />;
  if (m.kind === "system") return null;
  const mine = m.authorId === me;
  const name = person?.name ?? m.authorName;
  // A picture with nothing said: the time lies in its corner. One to three emojis: large, without a bubble.
  const picture = !m.body && !m.replyTo && m.files.length > 0 && m.files.every((f) => f.image && !f.removed);
  const big = m.files.length || m.pendingFiles || m.replyTo ? 0 : onlyEmojis(m.body);
  const bare = !!big && !m.deleted;
  const meta = <MessageMeta at={m.createdAt} edited={!!m.editedAt} pending={!!m.pending} tick={mine ? commTick(m, people, conv.reads) : null} over={picture} />;
  // Who it's from, once per group: not on your own, and not in a chat of two (the picture and the header say it).
  const from = mine || grouped || conv.otherUserId ? null : (
    <div className={cn("flex max-w-full min-w-0 flex-wrap items-baseline gap-x-2 text-[13px] leading-5", picture && "px-2 pt-0.5", bare && "px-1")}>
      <PersonMenu person={person} conv={conv} me={me} label={name}><span className="min-w-0 text-[13px] leading-5 font-semibold break-words text-bubble-link hover:underline">{name}</span></PersonMenu>
      {person?.label ? <span className="min-w-0 text-[11px] leading-4 break-words text-bubble-meta">{person.label}</span> : null}
    </div>
  );
  // The ⋯ menu, also at the end of what a long press opens.
  const options = (
    <>
      {m.body ? <DropdownItem onSelect={() => void navigator.clipboard?.writeText(m.body)}><Copy /> Copy text</DropdownItem> : null}
      {mine ? <DropdownItem onSelect={onInfo}><Info /> Message info</DropdownItem> : null}
      {ext.messageMenuItems?.(m)}
      {conv.canManageTopics && !m.parentId && conv.topics.length > 1 ? (
        <DropdownItem onSelect={onMove}><ArrowRightLeft /> Move to another topic</DropdownItem>
      ) : null}
      {mine ? (
        <>
          <DropdownSeparator />
          <DropdownItem onSelect={() => (setDraft(typedChatFormat(m)), setEditing(true))}><Pencil /> Edit</DropdownItem>
          <DropdownItem danger onSelect={() => (confirm("Delete this message?") ? onDelete(m) : null)}><Trash2 /> Delete</DropdownItem>
        </>
      ) : null}
    </>
  );
  return (
    <article
      {...touch.handlers}
      className={cn(
        "group relative flex min-w-0 touch-pan-y gap-1.5",
        // Holding a message isn't selecting its text. Not while editing: iPhones wouldn't let them type in the box.
        !editing && "[@media(hover:none)]:select-none [@media(hover:none)]:[-webkit-touch-callout:none]",
        grouped ? "pt-0.5" : "pt-2.5", m.pending && "opacity-60",
      )}
      data-message-id={m.id}
      data-grouped={grouped || undefined}
      data-mine={mine || undefined}
      aria-busy={m.pending || undefined}
    >
      {mine ? null : (
        <div className="w-8 shrink-0">{grouped ? null : <PersonMenu person={person} conv={conv} me={me} label={`${name}: message or call`}><Avatar name={name} size="md" /></PersonMenu>}</div>
      )}
      <SwipeArrow ref={touch.arrow} />
      <div ref={touch.slide} className={cn("flex min-w-0 flex-1 flex-col", mine ? "items-end" : "items-start")}>
        {mine ? <span className="sr-only">You</span> : from ? null : <span className="sr-only">{name}</span>}
        {m.parentId ? <p className="mb-0.5 px-1 text-xs text-bubble-meta">replied in a thread</p> : null}
        {editing && !m.deleted ? (
          <form
            className="w-full max-w-[37.5rem] space-y-2 rounded-[18px] bg-bubble-other p-2 shadow-xs"
            onSubmit={async (e) => {
              e.preventDefault();
              // Nothing changed: an older message's own *stars* stay as they are.
              if (draft === typedChatFormat(m)) return setEditing(false);
              if (await run(editCommMessageAction(m.id, draft))) setEditing(false);
            }}
          >
            <textarea
              ref={editBox}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                const k = markOfKey(e);
                if (!k) return;
                e.preventDefault();
                markBox(editBox.current, k, 5000, setDraft);
              }}
              rows={3}
              maxLength={5000}
              className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm"
              autoFocus
              aria-label="Edit message"
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm">Save</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
              <FormatBar area={editBox} onMark={(k) => markBox(editBox.current, k, 5000, setDraft)} />
            </div>
          </form>
        ) : (
          // Up to 78% of the row on a phone (beside a picture: of what's left of it), about 65% of the chat's
          // width on a computer (72% of the row, which has the sides off). The narrowest phones give more of it, so a short
          // message keeps its time on its own line there too.
          <div className={cn("relative min-w-0", panel ? "max-w-[85%] max-[359px]:max-w-[94%]" : cn("lg:max-w-[min(72%,100%-8rem)]", mine ? "max-w-[78%] max-[359px]:max-w-[88%]" : "max-w-[84%] max-[359px]:max-w-[94%]"))}>
            <MessageBubble mine={mine} first={!grouped} kind={m.deleted ? "gone" : picture ? "picture" : bare ? "bare" : "text"}>
              {from}
              {m.deleted ? (
                <p className="text-sm text-bubble-meta italic">This message was deleted.</p>
              ) : bare ? (
                <>
                  <p className={cn("leading-[1.15]", big === 1 ? "text-5xl" : "text-4xl")} data-big-emoji={big}>{m.body.trim()}</p>
                  <div className="-mt-2 flow-root pb-1">{meta}</div>
                </>
              ) : (
                <>
                  {m.replyTo ? <QuoteBlock quote={m.replyTo} me={me} onOpen={() => onQuote(m.replyTo!)} /> : null}
                  <MessageFiles files={m.files} />
                  {m.pendingFiles ? <p className="text-xs text-bubble-meta">Uploading {m.pendingFiles} {m.pendingFiles === 1 ? "file" : "files"}…</p> : null}
                  {/* The time ends the text's last line when there's room (WhatsApp style); under the files when nothing's said. */}
                  {m.body ? <MessageText body={m.body} format={m.format} people={people} me={me} end={meta} /> : picture ? meta : <div className="flow-root">{meta}</div>}
                </>
              )}
            </MessageBubble>
            {/* Beside the bubble (over its top where there's no room): on hover or keyboard focus, and while its menu is
                open. A touch screen has no hover: there it's a long press (all of this) and a swipe to the right (Reply). */}
            {!m.deleted && !m.pending ? (
              <div
                className={cn(
                  "absolute z-[4] flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:z-[6] has-[[data-state=open]]:opacity-100 [@media(hover:none)]:hidden",
                  panel ? OVER : cn(OVER_NARROW, "lg:top-0", mine ? "lg:right-full lg:pr-1" : "lg:left-full lg:pl-1"),
                  mine ? "max-lg:right-1" : "max-lg:left-1",
                  panel && (mine ? "right-1" : "left-1"),
                )}
                data-comm-actions
              >
                {onReact ? <ReactionPicker m={m} me={me} onReact={onReact} end={mine} /> : null}
                {onReply ? (
                  <button type="button" onClick={onReply} className={ACTION} aria-label="Reply" title="Reply">
                    <Reply className="size-4" />
                  </button>
                ) : null}
                <button type="button" onClick={onThread} className={ACTION} aria-label="Reply in thread" title="Reply in thread">
                  <MessageSquareReply className="size-4" />
                </button>
                <DropdownMenu trigger={<button type="button" className={ACTION} aria-label="Message options"><MoreHorizontal className="size-4" /></button>}>
                  {options}
                </DropdownMenu>
              </div>
            ) : null}
            <TouchMenu at={live ? touchAt : null} onClose={() => setTouchAt(null)}>
              {onReact ? <QuickReactions m={m} me={me} onReact={onReact} /> : null}
              {onReply ? <DropdownItem onSelect={onReply}><Reply /> Reply</DropdownItem> : null}
              <DropdownItem onSelect={onThread}><MessageSquareReply /> Reply in thread</DropdownItem>
              {options}
            </TouchMenu>
          </div>
        )}
        <Reactions m={m} me={me} byId={byId} onReact={onReact} />
        {m.movedFromName ? <p className="mt-0.5 px-1 text-xs text-bubble-meta">Moved from #{m.movedFromName}</p> : null}
        {!panel && !m.parentId && m.replyCount ? (
          <button type="button" onClick={onThread} className="mt-0.5 inline-flex min-h-6 items-center gap-1.5 rounded-full px-2 text-xs font-semibold text-bubble-link hover:underline">
            <MessageSquareReply className="size-3.5" /> {m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}
          </button>
        ) : null}
        {m.pending ? null : <div className="max-w-full min-w-0" data-comm-slot="message-footer">{ext.messageFooter?.(m)}</div>}
      </div>
    </article>
  );
}

function ThreadPanel({ thread, conv, me, topicName, topicId, people, byId, onClose, sending, onDelete, run, onReact, onInfo, onQuote }: {
  thread: CommThread | null;
  conv: CommConversation;
  me: string;
  topicName: string;
  topicId: string;
  people: CommPerson[];
  byId: Map<string, CommPerson>;
  onClose: () => void;
  sending: { onPending: (m: CommMessage) => void; onSent: (pendingId: string, saved: CommMessage) => void; onFailed: (pendingId: string) => void };
  onDelete: (m: CommMessage) => void;
  run: (p: Promise<{ ok?: boolean; error?: string }>) => Promise<boolean>;
  onReact?: ReactFn;
  onInfo: (m: CommMessage) => void;
  onQuote: (q: CommQuote) => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useKeepAtBottom(list);
  // A block body on purpose: scrollIntoView returns a Promise in current browsers, and React would call a returned
  // value as the effect's cleanup ("is not a function") on the next reply or when the panel closes.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [thread?.replies.length]);
  return (
    <aside className="fixed inset-x-0 top-[var(--chat-top,0px)] z-30 flex h-[var(--chat-height,100dvh)] flex-col bg-surface max-md:pt-[env(safe-area-inset-top)] md:static md:z-auto md:h-auto md:w-[22rem] md:shrink-0 md:border-l md:border-line lg:w-[26rem]" aria-label="Thread">
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="min-w-0">
          <h3 className="font-semibold text-ink">Thread</h3>
          {!isTeamDmKind(conv.kind) ? <p className="truncate text-xs text-muted">#{topicName}</p> : null}
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Close thread"><X className="size-4" /></button>
      </header>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-chat px-2 py-3 sm:px-3">
        {!thread ? (
          <p className="px-3 py-8 text-center text-sm text-bubble-meta">Loading…</p>
        ) : (
          <>
            <MessageRow m={thread.root} panel grouped={false} me={me} conv={conv} person={thread.root.authorId ? byId.get(thread.root.authorId) : undefined} people={people} onThread={() => {}} onMove={() => {}} onOpenTopic={() => {}} onDelete={onDelete} run={run} byId={byId} onReact={onReact} onInfo={() => onInfo(thread.root)} onQuote={onQuote} />
            <div className="mt-3 mb-1 text-center"><span className={PILL}>{thread.replies.length} {thread.replies.length === 1 ? "reply" : "replies"}</span></div>
            {thread.replies.map((r, i) => (
              <MessageRow key={r.id} m={{ ...r, parentId: null, replyCount: 0 }} panel grouped={follows(thread.replies[i - 1], r)} me={me} conv={conv} person={r.authorId ? byId.get(r.authorId) : undefined} people={people} onThread={() => {}} onMove={() => {}} onOpenTopic={() => {}} onDelete={onDelete} run={run} byId={byId} onReact={onReact} onInfo={() => onInfo(r)} onQuote={onQuote} />
            ))}
            <div ref={end} />
          </>
        )}
      </div>
      {thread ? <Composer key={thread.root.id} topicId={topicId} topicName={topicName} people={people} me={me} parentId={thread.root.id} placeholder="Reply…" {...sending} autoFocus disabled={!conv.canPost ? "This chat is archived." : null} /> : null}
    </aside>
  );
}

function MoveDialog({ myTeam, message, topics, onClose, run }: { myTeam: boolean; message: CommMessage; topics: CommTopic[]; onClose: () => void; run: (p: Promise<{ ok?: boolean; error?: string }>) => Promise<boolean> }) {
  const [to, setTo] = useState(topics[0]?.id ?? "");
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title="Move to another topic" description={myTeam ? "The message and its thread move." : "The message and its thread move. A note is left here for your team; the client doesn't see it."}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (to && (await run(moveCommMessageAction(message.id, to)))) onClose();
        }}
      >
        <blockquote className="line-clamp-3 rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink">{message.body ? <Formatted body={message.body} format={message.format} /> : "(files)"}</blockquote>
        <fieldset className="space-y-1">
          <legend className="mb-1 text-sm font-medium text-ink">Move to</legend>
          {topics.map((t) => (
            <label key={t.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-muted">
              <input type="radio" name="to" value={t.id} checked={to === t.id} onChange={() => setTo(t.id)} />#{t.name}
            </label>
          ))}
        </fieldset>
        <div className="flex justify-end">
          <Button type="submit" disabled={!to}>Move</Button>
        </div>
      </form>
    </Dialog>
  );
}

function PeopleButton({ people, me, online, now }: { people: CommPerson[]; me: string; online: number; now: number | null }) {
  const current = people.filter((p) => p.current);
  const groups: [string, CommPerson[]][] = [
    ["Agency team", current.filter((p) => p.side === "agency")],
    ["Client", current.filter((p) => p.side === "client")],
    ["Your team", current.filter((p) => p.side === "account")],
  ];
  return (
    <DropdownMenu
      trigger={
        <button type="button" className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1.5 text-sm text-muted hover:bg-surface-muted hover:text-ink sm:px-2" aria-label={`${current.length} people`}>
          <Users className="size-4" /> {current.length}
          {online ? <span className="size-2 rounded-full bg-success" aria-label={`${online} online`} /> : null}
        </button>
      }
    >
      <div className="max-h-80 w-72 overflow-y-auto">
        {groups.filter(([, list]) => list.length).map(([label, list]) => (
          <div key={label}>
            <DropdownLabel>{label}</DropdownLabel>
            {list.map((p) => (
              <div key={p.id} className="flex items-center gap-2 px-2 py-1.5" data-chat-person={p.id}>
                <span className="relative">
                  <Avatar name={p.name} size="sm" />
                  <PresenceDot online={p.id === me || (now === null ? p.online : commOnline(p.last_seen_at, now))} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">{p.name}{p.id === me ? " (you)" : ""}</span>
                  {p.label ? <span className="block truncate text-xs text-muted">{p.label}</span> : null}
                  <SeenLabel lastSeenAt={p.last_seen_at} now={now} self={p.id === me} className="block truncate text-xs" />
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </DropdownMenu>
  );
}
