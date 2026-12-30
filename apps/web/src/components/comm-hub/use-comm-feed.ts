"use client";

import type { CommCards } from "@asr/core/comm-cards-client";
import { isMyTeamKind, newerReceipts, withReceipt, withSeen, type CommConversation, type CommMessage, type CommReceipt, type CommSeen } from "@asr/core/comm-hub-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { commDelivered } from "./browser-rpc";
import { useMyTeamChannel } from "./my-team-live";

export type CommThread = { root: CommMessage; replies: CommMessage[] };
export type CommFeed = { now: string; conversation: CommConversation; messages: CommMessage[]; more: boolean | null; thread: CommThread | null; cards?: CommCards };

const NO_CARDS: CommCards = { tickets: [], meetings: [] };

const sortMessages = (list: CommMessage[]) => list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

function merge(cur: CommMessage[], next: CommMessage[], topicId: string) {
  const map = new Map(cur.map((m) => [m.id, m]));
  for (const m of next) {
    // A thread reply only shows in the topic when it was also sent there; a moved message leaves.
    if (m.topicId !== topicId || (m.parentId && !m.alsoInTopic)) map.delete(m.id);
    else map.set(m.id, m);
  }
  return sortMessages([...map.values()]);
}

/**
 * A Realtime channel's pings (they carry no content: ids and a time). Calls `onChange` (spread over a second, so a busy
 * chat doesn't arrive as one burst), `onPing` (the same ping at once, with its chat and topic), `onTyping` and
 * `onReceipt` (someone read a topic or was seen: the ticks change with nothing fetched). `connected` says whether to poll slowly or quickly.
 */
export function useCommChannel(name: string | null, handlers: {
  onChange: () => void;
  onPing?: (conversationId: string, topicId: string | null) => void;
  onTyping?: (p: { user_id: string; topic_id: string }) => void;
  onReceipt?: (r: CommReceipt) => void;
}) {
  const latest = useRef(handlers);
  latest.current = handlers;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!name) return;
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    void import("@supabase/supabase-js")
      .then(({ createClient }) => {
        if (cancelled) return;
        const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
        const channel = client
          .channel(name)
          .on("broadcast", { event: "changed" }, ({ payload }) => {
            const p = (payload ?? {}) as { conversation_id?: string; topic_id?: string };
            if (p.conversation_id) latest.current.onPing?.(p.conversation_id, p.topic_id ?? null);
            if (debounce) return;
            debounce = setTimeout(() => {
              debounce = null;
              latest.current.onChange();
            }, 250 + Math.random() * 750);
          })
          .on("broadcast", { event: "typing" }, ({ payload }) => latest.current.onTyping?.(payload as { user_id: string; topic_id: string }))
          .on("broadcast", { event: "receipt" }, ({ payload }) => latest.current.onReceipt?.(payload as CommReceipt))
          .subscribe((status) => setConnected(status === "SUBSCRIBED"));
        stop = () => void client.removeChannel(channel);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (debounce) clearTimeout(debounce);
      stop?.();
      setConnected(false);
    };
  }, [name]);
  return connected;
}

/** Runs `fn` every 30 s while Realtime is connected and every 8 s when it isn't (only while the tab is visible). */
export function usePoll(fn: () => void, connected: boolean, enabled = true) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") latest.current();
    }, connected ? 30_000 : 8_000);
    return () => clearInterval(t);
  }, [connected, enabled]);
}

export type CommFeedStart = { conversation: CommConversation; topicId: string; messages: CommMessage[]; more: boolean; thread: CommThread | null; threadId: string | null; now: string; cards?: CommCards };

/**
 * One conversation's live state (docs/COMM-HUB.md "Live updates"), modelled on the webinar room's feed: a ping on
 * `comm-<conversation>` refetches what changed since the last read from our server (RLS applies there); a slow poll
 * covers missed pings. Also who is typing. `clientView` reads as the client does (no move notes, no topic controls),
 * even for the agency's own team on the client's Team Chat page. My team chats ping on the person's own private channel
 * (`me`; my-team-live.ts) instead.
 */
export function useCommFeed(
  initial: CommFeedStart,
  opts: { clientView?: boolean; me?: string } = {},
) {
  const clientView = !!opts.clientView;
  const [conversation, setConversation] = useState(initial.conversation);
  const [topicId, setTopicId] = useState(initial.topicId);
  const [messages, setMessages] = useState(initial.messages);
  const [more, setMore] = useState(initial.more);
  const [threadId, setThreadId] = useState(initial.threadId);
  const [thread, setThread] = useState<CommThread | null>(initial.thread);
  const [cards, setCards] = useState<CommCards>(initial.cards ?? NO_CARDS);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [shows, setShows] = useState(0);
  const since = useRef(initial.now);
  const busy = useRef(false);
  const again = useRef(false);
  const view = useRef({ topicId, threadId });
  view.current = { topicId, threadId };

  /** The open thread, or none when it's gone (deleted, or moved to another topic): the panel closes. */
  const showThread = useCallback((id: string, next: CommThread | null, topic: string) => {
    if (next && next.root.id === id && next.root.topicId === topic) setThread(next);
    else {
      setThreadId(null);
      setThread(null);
    }
  }, []);

  const fetchFeed = useCallback(async (params: Record<string, string>) => {
    const q = new URLSearchParams({ conversation: initial.conversation.id, ...params, ...(clientView ? { view: "client" } : {}) });
    const res = await fetch(`/api/comm-hub/feed?${q}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as CommFeed;
  }, [initial.conversation.id, clientView]);

  const refresh = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      const { topicId: t, threadId: th } = view.current;
      const feed = await fetchFeed({ topic: t, since: since.current, ...(th ? { thread: th } : {}) });
      if (feed && view.current.topicId === t) {
        setConversation((cur) => newerReceipts(cur, feed.conversation));
        if (feed.cards) setCards(feed.cards);
        setMessages((cur) => merge(cur, feed.messages, t));
        if (th && view.current.threadId === th) showThread(th, feed.thread, t);
        since.current = feed.now;
      }
    } catch {
      // the next ping or poll tries again
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        void refresh();
      }
    }
  }, [fetchFeed, showThread]);

  const onTyping = (p: { user_id: string; topic_id: string }) => {
    if (p.topic_id !== view.current.topicId) return;
    setTyping((cur) => ({ ...cur, [p.user_id]: Date.now() }));
  };
  const onReceipt = (r: CommReceipt) => setConversation((cur) => withReceipt(cur, r));
  // A message in another topic of this chat: it reached them. (One in the open topic is read, which says it too.)
  const onPing = (_: string, topic: string | null) => {
    if (opts.me && topic && topic !== view.current.topicId) commDelivered(opts.me, initial.conversation.id);
  };
  const myTeam = isMyTeamKind(initial.conversation.kind);
  const shared = useCommChannel(myTeam ? null : `comm-${initial.conversation.id}`, { onChange: () => void refresh(), onPing, onTyping, onReceipt });
  const own = useMyTeamChannel(myTeam ? (opts.me ?? null) : null, {
    onChange: (id) => id === initial.conversation.id && void refresh(),
    onPing: (id, topic) => id === initial.conversation.id && onPing(id, topic),
    onTyping,
    onReceipt: (id, r) => id === initial.conversation.id && onReceipt(r),
  });
  const connected = shared || own;
  usePoll(() => void refresh(), connected);

  // Typing marks fade after 4 s.
  useEffect(() => {
    if (!Object.keys(typing).length) return;
    const t = setTimeout(() => setTyping((cur) => Object.fromEntries(Object.entries(cur).filter(([, at]) => Date.now() - at < 4_000))), 1_000);
    return () => clearTimeout(t);
  }, [typing]);

  /** Opens another topic (its newest page, which it returns; null when it failed or another was opened meanwhile). */
  const openTopic = useCallback(async (id: string) => {
    setTopicId(id);
    setThreadId(null);
    setThread(null);
    setMessages([]);
    setMore(false);
    setTyping({});
    const feed = await fetchFeed({ topic: id }).catch(() => null);
    if (feed && view.current.topicId === id) {
      setConversation(feed.conversation);
      if (feed.cards) setCards(feed.cards);
      setMessages(feed.messages);
      setMore(feed.messages.length >= 50);
      since.current = feed.now;
      return feed.messages;
    }
    return null;
  }, [fetchFeed]);

  /** Shows what the server sent for another topic or thread of this conversation, then reads what's new since. */
  const show = useCallback((next: CommFeedStart) => {
    setConversation(next.conversation);
    setTopicId(next.topicId);
    setMessages(next.messages);
    setMore(next.more);
    setThreadId(next.threadId);
    setThread(next.thread);
    if (next.cards) setCards(next.cards);
    setTyping({});
    since.current = next.now;
    setShows((n) => n + 1);
  }, []);

  // What's new is read at once when the page shown is an older one (the router keeps pages for 30 s) and when the chat
  // comes back on screen (an app in the background gets no pings), so a tapped notification's message is there.
  useEffect(() => {
    if (Date.now() - Date.parse(since.current) > 10_000) void refresh();
  }, [refresh, shows]);
  useEffect(() => {
    const read = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [refresh]);

  const loadEarlier = useCallback(async () => {
    const first = messages[0];
    if (!first) return;
    const feed = await fetchFeed({ topic: topicId, before: first.createdAt }).catch(() => null);
    if (feed && view.current.topicId === topicId) {
      setMessages((cur) => merge(feed.messages, cur, topicId));
      setMore(!!feed.more);
    }
  }, [fetchFeed, messages, topicId]);

  const openThread = useCallback(async (id: string | null) => {
    setThreadId(id);
    setThread(null);
    if (!id) return;
    const topic = view.current.topicId;
    const feed = await fetchFeed({ topic, since: since.current, thread: id }).catch(() => null);
    if (feed && view.current.threadId === id && view.current.topicId === topic) showThread(id, feed.thread, topic);
  }, [fetchFeed, showThread]);

  /**
   * Shows messages straight away: the person's "Sending…" copy, then the saved one in its place (`drop` takes the
   * copy out). Goes to the open topic (merge keeps out what isn't shown there) and to the open thread.
   */
  const putMessages = useCallback((list: CommMessage[], drop: string[] = []) => {
    const t = view.current.topicId;
    setMessages((cur) => merge(cur.filter((m) => !drop.includes(m.id)), list, t));
    setThread((cur) => {
      if (!cur) return cur;
      let root = cur.root;
      let replies = cur.replies.filter((r) => !drop.includes(r.id));
      for (const m of list) {
        if (m.id === root.id) root = m;
        else if (m.parentId === root.id) replies = [...replies.filter((r) => r.id !== m.id), m];
      }
      return { root, replies: sortMessages(replies) };
    });
  }, []);

  /** Changes a shown message at once (e.g. deleted), in the topic and the open thread; the next refresh brings the saved copy. */
  const patchMessage = useCallback((id: string, patch: Partial<CommMessage>) => {
    const apply = (m: CommMessage) => (m.id === id ? { ...m, ...patch } : m);
    setMessages((cur) => cur.map(apply));
    setThread((cur) => (cur ? { root: apply(cur.root), replies: cur.replies.map(apply) } : cur));
  }, []);

  /** Shows cards the person just made or changed straight away (by id); the next refresh brings the saved copies. */
  const putCards = useCallback((update: Partial<CommCards>) => {
    const upsert = <T extends { id: string }>(list: T[], add: T[] | undefined) => {
      if (!add?.length) return list;
      const byId = new Map(add.map((x) => [x.id, x]));
      return [...add.filter((x) => !list.some((y) => y.id === x.id)), ...list.map((x) => byId.get(x.id) ?? x)];
    };
    setCards((c) => ({ tickets: upsert(c.tickets, update.tickets), meetings: upsert(c.meetings, update.meetings) }));
  }, []);

  /** The heartbeat's answer: when the others here were last seen (Online / Last seen, and what reached them). */
  const seen = useCallback((s: CommSeen) => setConversation((cur) => withSeen(cur, s)), []);

  return { conversation, seen, topicId, messages, more, thread, threadId, cards, putCards, putMessages, patchMessage, typing: Object.keys(typing), connected, refresh, show, openTopic, loadEarlier, openThread };
}
