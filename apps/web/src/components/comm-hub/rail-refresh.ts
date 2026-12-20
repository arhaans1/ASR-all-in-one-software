export const COMM_RAIL_REFRESH = "asr:comm-rail-refresh";

/** Asks the Client Hub's list (when it's on the page) to read itself again: after your own send, edit or delete. */
export function refreshCommRail() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(COMM_RAIL_REFRESH));
}
