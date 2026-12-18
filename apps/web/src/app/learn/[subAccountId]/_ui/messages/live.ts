"use client";

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Live updates for Messages (docs/COMMUNITY.md "Messages"). The database sends a content-free "changed" ping on a
 * thread's topic (`mt-…`) and on each member's inbox topic (`mi-…`) through Supabase Realtime; on a ping the page
 * refetches through the server (signed session), so nothing private travels over Realtime. Typing is a broadcast that
 * carries only an opaque key. A poll covers missed pings: every 30 s while connected, every 6 s when not, paused while
 * the tab is hidden (and once on coming back). The Supabase client loads only when a Messages page opens, and one
 * client is shared by the inbox and the thread.
 */

let client: Promise<SupabaseClient | null> | null = null;
function realtime(): Promise<SupabaseClient | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Promise.resolve(null);
  client ??= import("@supabase/supabase-js")
    .then(({ createClient }) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }))
    .catch(() => null);
  return client;
}

export function useLiveTopic(topic: string | null | undefined, onChange: () => void, onTyping?: (key: string) => void) {
  const change = useRef(onChange);
  const typing = useRef(onTyping);
  useEffect(() => {
    change.current = onChange;
    typing.current = onTyping;
  });
  const channel = useRef<RealtimeChannel | null>(null);
  const [connected, setConnected] = useState(false);
  const lastTyping = useRef(0);

  useEffect(() => {
    if (!topic) return;
    let live = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    let stop: (() => void) | null = null;
    const poll = () => {
      timer = setTimeout(
        () => {
          if (document.visibilityState === "visible") change.current();
          if (!cancelled) poll();
        },
        live ? 30_000 : 6_000,
      );
    };
    poll();
    const visible = () => {
      if (document.visibilityState === "visible") change.current();
    };
    document.addEventListener("visibilitychange", visible);
    void realtime().then((c) => {
      if (!c || cancelled) return;
      const ch = c
        .channel(topic, { config: { broadcast: { self: false } } })
        .on("broadcast", { event: "changed" }, () => {
          if (debounce) return;
          debounce = setTimeout(() => {
            debounce = null;
            change.current();
          }, 150 + Math.random() * 250);
        })
        .on("broadcast", { event: "typing" }, (msg) => {
          const key = (msg.payload as { k?: unknown } | undefined)?.k;
          if (typeof key === "string" && key.length <= 32) typing.current?.(key);
        })
        .subscribe((status) => {
          const now = status === "SUBSCRIBED";
          // Back from a dropped connection: whatever was missed meanwhile.
          if (now && !live) change.current();
          live = now;
          setConnected(now);
        });
      channel.current = ch;
      stop = () => void c.removeChannel(ch);
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (debounce) clearTimeout(debounce);
      document.removeEventListener("visibilitychange", visible);
      channel.current = null;
      stop?.();
    };
  }, [topic]);

  /** Tells the others this member is typing (at most every 2.5 s; they show it for about 4 s). */
  const sendTyping = useCallback((key: string) => {
    const now = Date.now();
    // Only over a joined socket: typing isn't worth a REST call (send() falls back to one otherwise).
    if (now - lastTyping.current < 2500 || channel.current?.state !== "joined") return;
    lastTyping.current = now;
    void channel.current.send({ type: "broadcast", event: "typing", payload: { k: key } }).catch(() => {});
  }, []);

  return { connected, sendTyping };
}

/** Other parts of the page (the inbox, the sidebar badge) refresh when a thread was read or changed here. */
export const MESSAGES_CHANGED = "asr:messages-changed";
export const messagesChanged = () => window.dispatchEvent(new Event(MESSAGES_CHANGED));
