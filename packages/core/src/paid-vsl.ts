import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { verifyThankYouRef } from "./meta-browser";

/**
 * Paid VSL call booking (docs/FUNNELS.md "Paid VSL call booking"): the watch page's locked video. Access comes from the
 * signed thank-you reference the checkout adds after a payment (?asr_ty=, a paid order for the funnel's product) or the
 * contact's own signed watch link (?v=, sent by the funnel's emails). The page counts seconds actually played while in
 * view and sends beats; app.vsl_watch caps them and unlocks the "Book your call" button.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mac(value: string) {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  const key = createHmac("sha256", Buffer.from(raw, "base64")).update("paid-vsl-watch").digest();
  return createHmac("sha256", key).update(value).digest("base64url").slice(0, 22);
}

/** The contact's watch token for one page: "<contact id>.<signature>" (doesn't expire; it only opens this video). */
export const vslWatchToken = (pageId: string, contactId: string) => `${contactId}.${mac(`${pageId}:${contactId}`)}`;

export function verifyVslWatchToken(pageId: string, token: unknown): string | null {
  if (typeof token !== "string" || token.length > 80) return null;
  const [contactId, sig] = token.split(".");
  if (!contactId || !sig || !UUID.test(contactId) || !UUID.test(pageId)) return null;
  const want = mac(`${pageId}:${contactId}`);
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)) ? contactId : null;
}

/** The query parameter carrying the watch token. */
export const VSL_WATCH_PARAM = "v";

/** The contact's own link to a watch page. */
export const vslWatchLink = (origin: string, subAccountId: string, slug: string, pageId: string, contactId: string) =>
  `${origin}/p/${subAccountId}/${slug}?${VSL_WATCH_PARAM}=${encodeURIComponent(vslWatchToken(pageId, contactId))}`;

export type VslWatchAccess = {
  token: string;
  firstName: string;
  watched: number;
  position: number;
  unlockSeconds: number;
  unlocked: boolean;
};

type OpenRow = { contact_id: string; first_name: string; watched: number; position: number; unlock_seconds: number; unlocked: boolean };

/**
 * Who may watch this page's locked video (null: nobody, show the locked message). `watch`: the ?v= token; `thankYou`:
 * the ?asr_ty= reference after a payment. Runs as app_service.
 */
export async function openVslWatch(run: Run, pageId: string, opts: { watch?: string | null; thankYou?: string | null }): Promise<VslWatchAccess | null> {
  if (!UUID.test(pageId)) return null;
  const contact = opts.watch ? verifyVslWatchToken(pageId, opts.watch) : null;
  const ref = !contact && opts.thankYou ? verifyThankYouRef(opts.thankYou) : null;
  const order = ref?.kind === "o" ? ref.id : null;
  if (!contact && !order) return null;
  const [row] = await run((tx) => tx.execute<{ r: OpenRow | null }>(sql`select app.vsl_watch_open(${pageId}::uuid, ${contact}::uuid, ${order}::uuid) as r`));
  const r = row?.r;
  if (!r) return null;
  return { token: vslWatchToken(pageId, r.contact_id), firstName: r.first_name, watched: r.watched, position: r.position, unlockSeconds: r.unlock_seconds, unlocked: r.unlocked };
}

export type VslBeat = { watched: number; unlockSeconds: number; unlocked: boolean };

/** Records one beat from the watch page (seconds played since the last one, and the position). */
export async function recordVslWatch(run: Run, input: { pageId: unknown; token: unknown; seconds: unknown; position: unknown }): Promise<VslBeat | null> {
  const pageId = typeof input.pageId === "string" && UUID.test(input.pageId) ? input.pageId : null;
  const contact = pageId ? verifyVslWatchToken(pageId, input.token) : null;
  if (!pageId || !contact) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(86_400, Math.floor(v))) : 0);
  const [row] = await run((tx) =>
    tx.execute<{ r: { watched: number; unlock_seconds: number; unlocked: boolean } | null }>(
      sql`select app.vsl_watch(${pageId}::uuid, ${contact}::uuid, ${num(input.seconds)}::int, ${num(input.position)}::int) as r`,
    ),
  );
  const r = row?.r;
  return r ? { watched: r.watched, unlockSeconds: r.unlock_seconds, unlocked: r.unlocked } : null;
}

/** {{funnel.watch_link}} for an automation run: the contact's link to the funnel's watch page ("" if it has none). */
export async function workflowWatchLink(run: Run, enrollmentId: string, origin: string | null): Promise<string> {
  if (!origin) return "";
  const [row] = await run((tx) => tx.execute<{ w: { page_id: string; slug: string; sub_account_id: string; contact_id: string } | null }>(sql`select app.workflow_vsl_watch(${enrollmentId}::uuid) as w`));
  const w = row?.w;
  return w ? vslWatchLink(origin, w.sub_account_id, w.slug, w.page_id, w.contact_id) : "";
}
