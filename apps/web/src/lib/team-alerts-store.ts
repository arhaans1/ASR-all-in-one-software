"use client";

/**
 * Which alerts (components/team-alerts.tsx) this tab has dismissed. A dismissal hides the alert at once and is sent as a
 * plain keepalive request, so it still arrives when the person leaves or reloads the page straight away. Until the
 * server has confirmed it, it's also kept in sessionStorage: a reload that beats it hides the alert again and sends it
 * again. A page the server drew just before it took the dismissal still lists the alert, though the last page already
 * heard "ok": when each one was confirmed is kept too, so a page asked for before that hides it. One that fails puts the alert back, with a message (without an answer, the next page load tries again too).
 */
const KEY = "asr-alerts-read";
const DONE_KEY = "asr-alerts-done";
/** How far the clock behind performance.timeOrigin may be off from Date.now(). */
const CLOCK_SLACK_MS = 1000;
const TIMEOUT_MS = 20_000;
export const ALERT_READ_FAILED = "This alert couldn't be dismissed. Check your connection and try again.";

export type AlertsState = { hidden: ReadonlySet<string>; failed: ReadonlyMap<string, string> };
const EMPTY: AlertsState = { hidden: new Set(), failed: new Map() };
let state = EMPTY;
const listeners = new Set<() => void>();

export const alertsState = () => state;
export const alertsServerState = () => EMPTY;
export function subscribeAlerts(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

function update(change: (hidden: Set<string>, failed: Map<string, string>) => void) {
  const hidden = new Set(state.hidden);
  const failed = new Map(state.failed);
  change(hidden, failed);
  state = { hidden, failed };
  for (const fn of listeners) fn();
}

type Pending = Record<string, string[]>;
function pending(): Pending {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
    return saved && typeof saved === "object" && Object.values(saved).every((v) => Array.isArray(v)) ? (saved as Pending) : {};
  } catch {
    return {}; // storage blocked: the request alone has to do
  }
}
function setPending(subAccountId: string, change: (ids: string[]) => string[]) {
  try {
    const all = pending();
    const ids = change(all[subAccountId] ?? []);
    if (ids.length) all[subAccountId] = ids;
    else delete all[subAccountId];
    sessionStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // storage blocked
  }
}

/** When the server confirmed each dismissal (ms), by account and alert. */
function confirmed(): Record<string, Record<string, number>> {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(DONE_KEY) ?? "{}");
    return saved && typeof saved === "object" && Object.values(saved).every((v) => v && typeof v === "object") ? (saved as Record<string, Record<string, number>>) : {};
  } catch {
    return {};
  }
}
/** Confirmed after this page was asked for: the page may still list the alert. Older ones no longer matter. */
const sincePageStart = (at: number) => at + CLOCK_SLACK_MS >= performance.timeOrigin;
function setConfirmed(subAccountId: string, keys: string[]) {
  try {
    const all = confirmed();
    const kept = Object.entries(all[subAccountId] ?? {}).filter(([, at]) => sincePageStart(at));
    all[subAccountId] = Object.fromEntries([...kept, ...keys.map((key) => [key, Date.now()] as const)].slice(-50));
    sessionStorage.setItem(DONE_KEY, JSON.stringify(all));
  } catch {
    // storage blocked
  }
}

/**
 * What an alert is hidden by: its id. A conversation has one alert that starts over with each new message, so there it's
 * the id and the time: dismissing one message never hides the next.
 */
export const alertKey = (a: { id: string; kind?: string; at?: number }) => (a.kind === "conversation_message" ? `${a.id}|${a.at ?? 0}` : a.id);
const idOf = (key: string) => key.split("|")[0]!;

/** Only hides an alert here, for one that something else marks read. */
export const hideAlert = (key: string) => update((hidden) => hidden.add(key));

/** Marks alerts read for good (`keys`: see alertKey). */
export async function readAlerts(subAccountId: string, keys: string[]): Promise<void> {
  if (!keys.length) return;
  update((hidden, failed) => {
    for (const key of keys) {
      hidden.add(key);
      failed.delete(key);
    }
  });
  setPending(subAccountId, (all) => [...new Set([...all, ...keys])].slice(-50));
  let error: string | null = ALERT_READ_FAILED;
  try {
    const res = await fetch(`/api/alerts/${subAccountId}/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: keys.map(idOf) }),
      keepalive: true,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // A signed-out session answers with the sign-in page (200), so only the route's own "ok" counts.
    const answer = (await res.json()) as { ok?: boolean; error?: string };
    error = answer.ok ? null : (answer.error ?? ALERT_READ_FAILED);
    if (error === null) setConfirmed(subAccountId, keys);
    setPending(subAccountId, (all) => all.filter((key) => !keys.includes(key)));
  } catch (e) {
    // No answer: a page being left lands here too, so it stays pending and the next page load tries again.
    console.error("dismissing an alert failed", e);
  }
  if (error === null) return;
  const message = error;
  update((hidden, failed) => {
    for (const key of keys) {
      hidden.delete(key);
      failed.set(key, message);
    }
  });
}

/**
 * After a page load: dismissals the last page sent without hearing back, of alerts that are still here (`shown`: their
 * keys), are hidden and sent again. The others arrived; one that arrived while this page was already being made is only hidden.
 */
export function resumeAlertReads(subAccountId: string, shown: string[]) {
  const done = confirmed()[subAccountId] ?? {};
  const stale = shown.filter((key) => !state.hidden.has(key) && done[key] !== undefined && sincePageStart(done[key]));
  if (stale.length) update((hidden) => stale.forEach((key) => hidden.add(key)));
  const unsure = (pending()[subAccountId] ?? []).filter((key) => shown.includes(key) && !state.hidden.has(key));
  setPending(subAccountId, (all) => all.filter((key) => state.hidden.has(key) || unsure.includes(key)));
  void readAlerts(subAccountId, unsure);
}
