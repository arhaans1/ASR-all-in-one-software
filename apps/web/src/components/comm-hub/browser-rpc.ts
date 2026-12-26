"use client";

import type { CommSeen } from "@asr/core/comm-hub-client";

/**
 * What the chats tell Supabase straight from the browser, with the person's own session (docs/COMM-HUB.md "Called
 * straight from the browser"): that they're here, what they read and what reached them. These run all day in every open
 * chat, so they never go through one of our server functions. The database checks everything again (public.comm_*).
 */

/** The person's own access token and id, from the session cookie (refreshed when it ran out). */
export async function browserSession(url: string, key: string): Promise<{ token: string; userId: string } | null> {
  const { createBrowserClient } = await import("@supabase/ssr");
  const auth = createBrowserClient(url, key, { auth: { autoRefreshToken: false, detectSessionInUrl: false } }).auth;
  const session = (await auth.getSession()).data.session;
  return session ? { token: session.access_token, userId: session.user.id } : null;
}

/**
 * Calls `public.<fn>` as the person. `me` is who the page shows: during "Log in as" the browser's session is still the
 * real person's, so nothing is sent (nobody goes online, or reads, for someone else). Its answer, or null when there is none.
 */
async function rpc(fn: "comm_seen" | "comm_read" | "comm_delivered", me: string, args: Record<string, string | null>): Promise<unknown> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  try {
    const session = await browserSession(url, key);
    if (!session || session.userId !== me) return null;
    const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: key, authorization: `Bearer ${session.token}`, "content-type": "application/json" },
      body: JSON.stringify({ p_me: me, ...args }),
    });
    return res.ok && res.status !== 204 ? await res.json() : null;
  } catch {
    return null; // offline or signed out: the next beat or message tries again
  }
}

/** The person is here, on this topic (or on none). Answers when the others in that chat were last seen. */
export const commSeen = async (me: string, agencyId: string, topicId: string | null) => (await rpc("comm_seen", me, { p_agency: agencyId, p_topic: topicId })) as CommSeen | null;
/** The open topic is read, up to now. */
export const commRead = (me: string, topicId: string) => rpc("comm_read", me, { p_topic: topicId });

const acks = new Map<string, ReturnType<typeof setTimeout>>();
/** Something new in a chat they have but aren't looking at: it reached them (two grey ticks). A burst is one call. */
export function commDelivered(me: string, conversationId: string | null | undefined) {
  if (!conversationId || acks.has(conversationId) || document.visibilityState !== "visible") return;
  acks.set(
    conversationId,
    setTimeout(() => {
      acks.delete(conversationId);
      if (document.visibilityState === "visible") void rpc("comm_delivered", me, { p_conversation: conversationId });
    }, 400 + Math.random() * 800),
  );
}
/** Whether this chat's own pane is on the page (it says itself what was read or arrived). */
export const paneOpen = (conversationId: string) => !!document.querySelector(`[data-comm-conversation="${CSS.escape(conversationId)}"]`);
