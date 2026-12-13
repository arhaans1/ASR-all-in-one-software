/**
 * The thread as shown: the page's messages plus what "Send" just returned (docs/CONVERSATIONS.md "Sending").
 * One row per message id, oldest first. The page's copy wins: a page without the new message is from before the
 * send, and one with it is the refresh after it (e.g. queued → delivered).
 */
export function mergeThread<M extends { id: string; createdAt: Date | string }>(fromPage: M[], fromSend: M[]): M[] {
  if (!fromSend.length) return fromPage;
  const byId = new Map<string, M>();
  for (const m of fromSend) byId.set(m.id, m);
  for (const m of fromPage) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

/**
 * Whether the page has caught up with the send: it already has the newest message "Send" returned. From then on the
 * page alone is the thread (the sent copy is dropped), so later changes such as a deleted message show as they are.
 */
export function pageCaughtUp<M extends { id: string; createdAt: Date | string }>(fromPage: M[], fromSend: M[]): boolean {
  if (!fromSend.length) return true;
  const newest = fromSend.reduce((a, b) => (new Date(b.createdAt).getTime() >= new Date(a.createdAt).getTime() ? b : a));
  return fromPage.some((m) => m.id === newest.id);
}
