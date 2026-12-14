import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { deleteCalendar } from "../calendars";
import { UserFacingError } from "../errors";
import { deleteForm } from "../forms";
import { deleteFunnel } from "../funnels";
import { deletePage } from "../pages";
import { deleteProduct } from "../payments";
import { deleteWebsite } from "../websites";
import { listBuildCheckpoints, mustBuildSession, planRestore, type BuildAsset } from "./sessions";

export type LaterRecordKind = BuildAsset["kind"];

/**
 * A record a build made after a version (docs/AI-BUILDER.md "Restoring"), as it is now: still there or not, and what
 * uses it (a form's submissions, a calendar's bookings, a product's sales, a live page), so the person decides what to
 * delete after restoring to that version.
 */
export type LaterRecord = { kind: LaterRecordKind; id: string; name: string; uses: string | null };

const KINDS: LaterRecordKind[] = ["funnel", "website", "page", "form", "calendar", "product"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The records made after `version` that still exist (as the person: RLS), in a stable order, with what uses them. */
export async function buildLaterRecords(tx: UserTx, subAccountId: string, sessionId: string, version: number): Promise<LaterRecord[]> {
  await mustBuildSession(tx, subAccountId, sessionId);
  const plan = planRestore(await listBuildCheckpoints(tx, subAccountId, sessionId), version);
  const wanted = new Map<string, { kind: LaterRecordKind; id: string }>();
  for (const a of plan.laterAssets) if (KINDS.includes(a.kind) && UUID.test(a.id)) wanted.set(`${a.kind}:${a.id}`, { kind: a.kind, id: a.id });
  for (const p of plan.newerPages) if (UUID.test(p.pageId)) wanted.set(`page:${p.pageId}`, { kind: "page", id: p.pageId });
  const ids = (kind: LaterRecordKind) => [...wanted.values()].filter((w) => w.kind === kind).map((w) => w.id);
  const list = (values: string[]) =>
    sql.join(
      values.map((v) => sql`${v}::uuid`),
      sql`, `,
    );
  const out: LaterRecord[] = [];
  const read = async (kind: LaterRecordKind, query: (values: ReturnType<typeof list>) => ReturnType<typeof sql>, uses: (row: Record<string, unknown>) => string | null) => {
    const values = ids(kind);
    if (!values.length) return;
    const rows = await tx.execute<Record<string, unknown>>(query(list(values)));
    for (const r of rows) out.push({ kind, id: String(r.id), name: String(r.name ?? ""), uses: uses(r) });
  };
  await read(
    "funnel",
    (v) => sql`select id, name from public.funnels where sub_account_id = ${subAccountId} and id in (${v}) order by name`,
    () => null,
  );
  await read(
    "website",
    (v) =>
      sql`select id, name, (select count(*) from public.pages p where p.website_id = w.id and p.published_at is not null)::int as live from public.websites w where sub_account_id = ${subAccountId} and id in (${v}) order by name`,
    (r) => (Number(r.live) > 0 ? `${plural(Number(r.live), "live page")}` : null),
  );
  await read(
    "page",
    (v) => sql`select id, title as name, published_at is not null as live from public.pages where sub_account_id = ${subAccountId} and id in (${v}) order by title`,
    (r) => (r.live ? "live" : null),
  );
  await read(
    "form",
    (v) =>
      sql`select id, name, (select count(*) from public.form_submissions s where s.form_id = f.id)::int as n from public.forms f where sub_account_id = ${subAccountId} and id in (${v}) order by name`,
    (r) => (Number(r.n) > 0 ? plural(Number(r.n), "submission") : null),
  );
  await read(
    "calendar",
    (v) =>
      sql`select id, name, (select count(*) from public.appointments a where a.calendar_id = c.id)::int as n from public.calendars c where sub_account_id = ${subAccountId} and id in (${v}) order by name`,
    (r) => (Number(r.n) > 0 ? plural(Number(r.n), "booking") : null),
  );
  await read(
    "product",
    (v) =>
      sql`select id, name, ((select count(*) from public.orders o where o.product_id = p.id and o.status in ('paid', 'refunded')) + (select count(*) from public.subscriptions s where s.product_id = p.id and s.status <> 'pending'))::int as n from public.products p where sub_account_id = ${subAccountId} and id in (${v}) order by name`,
    (r) => (Number(r.n) > 0 ? plural(Number(r.n), "sale") : null),
  );
  return out;
}

/**
 * Deletes the records the person picked from those a build made after `version` (and only those), each with the app's
 * own delete for its kind and its rules (a product that sold can't go; funnels: admins). As the person (RLS). A
 * record in use (submissions, bookings, sales, a live page) goes only when `confirmInUse` is set: the person was asked
 * by name. Returns what went and what didn't, with why.
 */
export async function removeBuildLaterRecords(
  tx: UserTx,
  subAccountId: string,
  sessionId: string,
  version: number,
  picked: { kind: LaterRecordKind; id: string }[],
  opts: { confirmInUse?: boolean } = {},
): Promise<{ removed: LaterRecord[]; kept: (LaterRecord & { reason: string })[] }> {
  const later = await buildLaterRecords(tx, subAccountId, sessionId, version);
  const byKey = new Map(later.map((r) => [`${r.kind}:${r.id}`, r]));
  const removed: LaterRecord[] = [];
  const kept: (LaterRecord & { reason: string })[] = [];
  const order = (k: LaterRecordKind) => KINDS.indexOf(k);
  const todo = [...new Map(picked.map((p) => [`${p.kind}:${p.id}`, p])).values()].sort((a, b) => order(a.kind) - order(b.kind));
  for (const p of todo) {
    const r = byKey.get(`${p.kind}:${p.id}`);
    if (!r) continue;
    if (r.uses && !opts.confirmInUse) {
      kept.push({ ...r, reason: `It has ${r.uses}: confirm to delete it.` });
      continue;
    }
    try {
      // Each delete in its own savepoint, so one refused delete doesn't undo the others.
      await tx.transaction(async (sp) => {
        if (r.kind === "funnel") await deleteFunnel(sp, subAccountId, r.id);
        else if (r.kind === "website") await deleteWebsite(sp, subAccountId, r.id);
        else if (r.kind === "page") await deletePage(sp, subAccountId, r.id);
        else if (r.kind === "form") await deleteForm(sp, subAccountId, r.id);
        else if (r.kind === "calendar") await deleteCalendar(sp, subAccountId, r.id);
        else if (r.kind === "product") await deleteProduct(sp, subAccountId, r.id);
      });
      removed.push(r);
    } catch (error) {
      kept.push({ ...r, reason: error instanceof UserFacingError ? error.message : "It couldn't be deleted." });
    }
  }
  // A delete that row-level security filtered out changes nothing without an error: anything still there wasn't deleted.
  if (removed.length) {
    const still = new Set((await buildLaterRecords(tx, subAccountId, sessionId, version)).map((r) => `${r.kind}:${r.id}`));
    for (const r of removed.filter((x) => still.has(`${x.kind}:${x.id}`))) kept.push({ ...r, reason: "You don't have permission to delete it." });
    return { removed: removed.filter((x) => !still.has(`${x.kind}:${x.id}`)), kept };
  }
  return { removed, kept };
}
