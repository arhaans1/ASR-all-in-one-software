"use client";

import type { CommReceipt } from "@asr/core/comm-hub-client";
import { useEffect, useRef, useState } from "react";
import { browserSession } from "./browser-rpc";

/**
 * Live pings for a client account's My team (docs/COMM-HUB.md "My team"). Unlike the other chats' channels, this one is
 * private: `comm-my-<me>` can be joined only with that person's own sign-in (Realtime's own rules, `comm_my_receive`),
 * so nobody else, the agency included, can even see that something happened there. Pings carry ids only; what changed is
 * read from our server as the person. One connection serves the whole page.
 */
type Payload = { conversation_id?: string; topic_id?: string; user_id?: string; call_id?: string; read_at?: string; seen_at?: string };
type Listener = { event: (name: string, payload: Payload) => void; connected: (on: boolean) => void };
type Live = { listeners: Set<Listener>; on: boolean; stop: () => void };
const open = new Map<string, Live>();

/** The person's own access token. Asked for on every heartbeat. */
const sessionToken = async (url: string, key: string) => (await browserSession(url, key))?.token ?? null;

function start(me: string): Live {
  const live: Live = { listeners: new Set(), on: false, stop: () => undefined };
  const set = (on: boolean) => {
    live.on = on;
    live.listeners.forEach((l) => l.connected(on));
  };
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  let stopped = false;
  live.stop = () => void (stopped = true);
  if (!url || !key) return live;
  void import("@supabase/supabase-js")
    .then(async ({ createClient }) => {
      // Without a sign-in there's nothing to join; the slow poll covers it.
      if (stopped || !(await sessionToken(url, key)) || stopped) return;
      const client = createClient(url, key, { accessToken: () => sessionToken(url, key) });
      await client.realtime.setAuth();
      if (stopped) return;
      const channel = client.channel(`comm-my-${me}`, { config: { private: true } });
      for (const name of ["changed", "typing", "receipt", "call"]) {
        channel.on("broadcast", { event: name }, ({ payload }) => live.listeners.forEach((l) => l.event(name, (payload ?? {}) as Payload)));
      }
      channel.subscribe((status) => !stopped && set(status === "SUBSCRIBED"));
      live.stop = () => {
        stopped = true;
        void client.removeChannel(channel);
      };
    })
    .catch(() => undefined);
  return live;
}

/** Listens on the person's own My team channel (`me` null: not at all). Returns whether it's connected. */
export function useMyTeamChannel(
  me: string | null,
  handlers: {
    onChange?: (conversationId: string) => void;
    /** The same ping, at once and with its topic. */
    onPing?: (conversationId: string, topicId: string | null) => void;
    onReceipt?: (conversationId: string, r: CommReceipt) => void;
    onTyping?: (p: { user_id: string; topic_id: string }) => void;
    onCall?: (roomId: string) => void;
  },
) {
  const latest = useRef(handlers);
  latest.current = handlers;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!me) return;
    const waiting = new Map<string, ReturnType<typeof setTimeout>>();
    const listener: Listener = {
      connected: setConnected,
      event: (name, p) => {
        if (name === "call") return latest.current.onCall?.(p.call_id ?? "");
        if (name === "typing") return void (p.user_id && p.topic_id && latest.current.onTyping?.({ user_id: p.user_id, topic_id: p.topic_id }));
        if (name === "receipt") return void (p.user_id && latest.current.onReceipt?.(p.conversation_id ?? "", { user_id: p.user_id, topic_id: p.topic_id, read_at: p.read_at, seen_at: p.seen_at }));
        if (p.conversation_id) latest.current.onPing?.(p.conversation_id, p.topic_id ?? null);
        // Spread over a moment, one per chat, so a burst of messages is one read.
        const id = p.conversation_id ?? "";
        if (waiting.has(id)) return;
        waiting.set(id, setTimeout(() => (waiting.delete(id), latest.current.onChange?.(id)), 150 + Math.random() * 350));
      },
    };
    let live = open.get(me);
    if (!live) open.set(me, (live = start(me)));
    live.listeners.add(listener);
    setConnected(live.on);
    const mine = live;
    return () => {
      waiting.forEach((t) => clearTimeout(t));
      mine.listeners.delete(listener);
      setConnected(false);
      // Kept for a moment: moving between chats takes the listeners off and puts them on again.
      setTimeout(() => {
        if (mine.listeners.size || open.get(me) !== mine) return;
        open.delete(me);
        mine.stop();
      }, 2_000);
    };
  }, [me]);
  return connected;
}
