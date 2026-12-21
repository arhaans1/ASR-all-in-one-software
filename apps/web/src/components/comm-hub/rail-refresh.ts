export const COMM_RAIL_REFRESH = "asr:comm-rail-refresh";
export const COMM_RAIL_READ = "asr:comm-rail-read";
/** A topic of this conversation was opened (`saved` once the read is stored); `left` is what's unread in its other topics. */
export type CommRailReadDetail = { conversationId: string; left: number; saved: boolean };

/** Asks the Client Hub's list (when it's on the page) to read itself again: after your own send, edit or delete. */
export function refreshCommRail() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(COMM_RAIL_REFRESH));
}

/**
 * Tells the Client Hub's list that a topic of this conversation was opened: its unread badge drops at once to what's
 * left in its other topics, and the list reads itself again once the read is saved (`saved`).
 */
export function markCommRailRead(detail: CommRailReadDetail) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<CommRailReadDetail>(COMM_RAIL_READ, { detail }));
}
