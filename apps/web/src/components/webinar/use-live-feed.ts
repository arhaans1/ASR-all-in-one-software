"use client";

import type { LiveFeed, LiveMessage } from "@asr/core";
import type { LiveState } from "@asr/core/webinar-live-state";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A live webinar room's updates. The database sends a "something changed" ping on the webinar's
 * Supabase Realtime channel (free tier); on a ping we fetch what's new from our server. A slow poll
 * covers missed pings (every 30 s when Realtime is connected, 8 s when it isn't).
 */
export function useLiveFeed(token: string, topic: string, enabled: boolean, initial: LiveState) {
  const [state, setState] = useState<LiveState>(initial);
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [viewers, setViewers] = useState(0);
  const after = useRef<string | null>(null);
  const busy = useRef(false);
  const again = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      const q = new URLSearchParams({ token });
      if (after.current) q.set("after", after.current);
      const res = await fetch(`/api/webinars/live?${q}`, { cache: "no-store" });
      if (res.ok) {
        const feed = (await res.json()) as LiveFeed;
        setState(feed.state);
        setViewers(feed.viewers);
        setMessages((cur) => {
          const map = new Map(cur.map((m) => [m.id, m]));
          for (const m of feed.messages) map.set(m.id, m);
          // The host's pin / highlight / hide, also on messages we already have (a message without flags has none).
          const flags = feed.flags ?? {};
          return [...map.values()]
            .map((m) => ({ ...m, pinned: !!flags[m.id]?.pinned, highlighted: !!flags[m.id]?.highlighted, hidden: !!flags[m.id]?.hidden }))
            .sort((a, b) => a.created_at.localeCompare(b.created_at));
        });
        after.current = feed.now;
      }
    } catch {
      // try again on the next ping or poll
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        void refresh();
      }
    }
  }, [token]);

  useEffect(() => {
    if (!enabled) return;
    let connected = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    let stop: (() => void) | null = null;
    let cancelled = false;
    const poll = () => {
      timer = setTimeout(async () => {
        if (document.visibilityState === "visible") await refresh();
        if (!cancelled) poll();
      }, connected ? 30_000 : 8_000);
    };
    void refresh();
    poll();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (url && key && topic) {
      void import("@supabase/supabase-js")
        .then(({ createClient }) => {
          if (cancelled) return;
          const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
          const channel = client
            .channel(`webinar-${topic}`)
            .on("broadcast", { event: "changed" }, () => {
              // Spread the refetches a little so a busy chat doesn't arrive as one burst.
              if (debounce) return;
              debounce = setTimeout(() => {
                debounce = null;
                void refresh();
              }, 300 + Math.random() * 900);
            })
            .subscribe((status) => {
              connected = status === "SUBSCRIBED";
            });
          stop = () => void client.removeChannel(channel);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (debounce) clearTimeout(debounce);
      stop?.();
    };
  }, [enabled, refresh, topic]);

  return { state, messages, viewers, refresh };
}
