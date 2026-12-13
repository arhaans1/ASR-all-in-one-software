import { aiBuildCheckpoints, aiBuildMessages, aiBuildSessions, pages, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "../errors";

/**
 * Build with AI sessions (docs/AI-BUILDER.md): a chat thread per build, and version checkpoints of every page it
 * touched. Everything runs as the signed-in person (RLS: the Funnels module).
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };

export const BUILD_TARGET_KINDS = ["funnel", "website", "page"] as const;
export type BuildTargetKind = (typeof BUILD_TARGET_KINDS)[number];
export const BUILD_MODES = ["html", "blocks"] as const;
export type BuildMode = (typeof BUILD_MODES)[number];

export const newBuildSessionInput = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  targetKind: z.enum(BUILD_TARGET_KINDS).optional(),
  targetId: z.uuid().optional(),
  mode: z.enum(BUILD_MODES).optional(),
});

export type BuildSession = typeof aiBuildSessions.$inferSelect;

export async function createBuildSession(tx: UserTx, scope: Scope, input: z.input<typeof newBuildSessionInput> = {}): Promise<BuildSession> {
  const data = newBuildSessionInput.parse(input);
  if (data.targetId && !data.targetKind) throw new UserFacingError("Say what the target is (funnel, website or page).");
  const [row] = await tx
    .insert(aiBuildSessions)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      title: data.title ?? "New build",
      targetKind: data.targetKind ?? null,
      targetId: data.targetId ?? null,
      mode: data.mode ?? "html",
      createdBy: scope.userId,
    })
    .returning();
  return row!;
}

export async function listBuildSessions(tx: UserTx, subAccountId: string, opts: { targetId?: string; limit?: number } = {}) {
  return tx
    .select()
    .from(aiBuildSessions)
    .where(and(eq(aiBuildSessions.subAccountId, subAccountId), opts.targetId ? eq(aiBuildSessions.targetId, opts.targetId) : undefined))
    .orderBy(desc(aiBuildSessions.updatedAt))
    .limit(Math.min(opts.limit ?? 50, 200));
}

export async function getBuildSession(tx: UserTx, subAccountId: string, sessionId: string): Promise<BuildSession | null> {
  const [row] = await tx.select().from(aiBuildSessions).where(and(eq(aiBuildSessions.subAccountId, subAccountId), eq(aiBuildSessions.id, sessionId)));
  return row ?? null;
}

export async function mustBuildSession(tx: UserTx, subAccountId: string, sessionId: string): Promise<BuildSession> {
  const s = await getBuildSession(tx, subAccountId, sessionId);
  if (!s) throw new UserFacingError("That build no longer exists.");
  return s;
}

export async function updateBuildSession(
  tx: UserTx,
  subAccountId: string,
  sessionId: string,
  patch: Partial<Pick<BuildSession, "title" | "targetKind" | "targetId" | "mode" | "provider" | "model" | "status" | "lastError">>,
) {
  await tx
    .update(aiBuildSessions)
    .set({ ...patch, ...(patch.title ? { title: patch.title.trim().slice(0, 120) || "New build" } : {}), ...(patch.lastError ? { lastError: patch.lastError.slice(0, 1000) } : {}) })
    .where(and(eq(aiBuildSessions.subAccountId, subAccountId), eq(aiBuildSessions.id, sessionId)));
}

export async function deleteBuildSession(tx: UserTx, subAccountId: string, sessionId: string) {
  await tx.delete(aiBuildSessions).where(and(eq(aiBuildSessions.subAccountId, subAccountId), eq(aiBuildSessions.id, sessionId)));
}

// ── The thread ──────────────────────────────────────────────────────────────────────────

export type BuildMessageRole = "user" | "assistant" | "tool";
export type BuildMessage = typeof aiBuildMessages.$inferSelect;

export async function listBuildMessages(tx: UserTx, subAccountId: string, sessionId: string): Promise<BuildMessage[]> {
  return tx
    .select()
    .from(aiBuildMessages)
    .where(and(eq(aiBuildMessages.subAccountId, subAccountId), eq(aiBuildMessages.sessionId, sessionId)))
    .orderBy(asc(aiBuildMessages.seq));
}

/** The newest turn number (0 before the first message). */
export async function lastBuildTurn(tx: UserTx, sessionId: string): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`coalesce(max(${aiBuildMessages.turn}), 0)::int` }).from(aiBuildMessages).where(eq(aiBuildMessages.sessionId, sessionId));
  return r?.n ?? 0;
}

/** Adds messages at the end of the thread, in order. */
export async function appendBuildMessages(
  tx: UserTx,
  scope: Scope,
  sessionId: string,
  turn: number,
  messages: { role: BuildMessageRole; content: Record<string, unknown>; inputTokens?: number; outputTokens?: number }[],
) {
  if (!messages.length) return;
  const [r] = await tx.select({ n: sql<number>`coalesce(max(${aiBuildMessages.seq}), 0)::int` }).from(aiBuildMessages).where(eq(aiBuildMessages.sessionId, sessionId));
  let seq = r?.n ?? 0;
  await tx.insert(aiBuildMessages).values(
    messages.map((m) => ({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      sessionId,
      turn,
      seq: ++seq,
      role: m.role,
      content: m.content,
      inputTokens: m.inputTokens ?? 0,
      outputTokens: m.outputTokens ?? 0,
      createdBy: scope.userId,
    })),
  );
  await tx.update(aiBuildSessions).set({ updatedAt: new Date() }).where(eq(aiBuildSessions.id, sessionId));
}

// ── Checkpoints (version history) ────────────────────────────────────────────────────────

/** A page as a checkpoint keeps it: its draft after the turn, and (first time only) its draft before this build. */
export type CheckpointPage = { pageId: string; title: string; slug: string; content: Record<string, unknown>; before?: Record<string, unknown> | null };
export type BuildAsset = { kind: "funnel" | "page" | "form" | "calendar" | "product" | "website"; id: string; name: string };
export type BuildCheckpoint = typeof aiBuildCheckpoints.$inferSelect;

export async function listBuildCheckpoints(tx: UserTx, subAccountId: string, sessionId: string): Promise<BuildCheckpoint[]> {
  return tx
    .select()
    .from(aiBuildCheckpoints)
    .where(and(eq(aiBuildCheckpoints.subAccountId, subAccountId), eq(aiBuildCheckpoints.sessionId, sessionId)))
    .orderBy(asc(aiBuildCheckpoints.version));
}

/** The tracking code is edited on its own screen (and needs its own permission): checkpoints neither keep nor restore it. */
const withoutCode = (content: unknown): Record<string, unknown> => {
  const { headCode: _h, bodyCode: _b, ...rest } = (content ?? {}) as Record<string, unknown>;
  return rest;
};

/** Pages' current drafts, as stored. */
export async function readPageDrafts(tx: UserTx, subAccountId: string, pageIds: string[]) {
  if (!pageIds.length) return new Map<string, { title: string; slug: string; content: Record<string, unknown> }>();
  const rows = await tx
    .select({ id: pages.id, title: pages.title, slug: pages.slug, content: pages.content })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, pageIds)));
  return new Map(rows.map((r) => [r.id, { title: r.title, slug: r.slug, content: withoutCode(r.content) }]));
}

/**
 * Saves the state after a turn as the next version: every page this build has touched so far (their drafts now), the
 * drafts the pages first touched in this turn had before (`before`, read by the caller before its first change), and
 * the records the turn created. Returns null when nothing has been touched yet.
 */
export async function createBuildCheckpoint(
  tx: UserTx,
  scope: Scope,
  sessionId: string,
  input: { turn: number; summary: string; touchedPageIds: string[]; before: Map<string, Record<string, unknown> | null>; assets: BuildAsset[] },
): Promise<BuildCheckpoint | null> {
  const session = await mustBuildSession(tx, scope.subAccountId, sessionId);
  const previous = await listBuildCheckpoints(tx, scope.subAccountId, sessionId);
  const known = new Set(previous.flatMap((c) => (c.pages as CheckpointPage[]).map((p) => p.pageId)));
  const ids = [...new Set([...known, ...input.touchedPageIds])];
  if (!ids.length && !input.assets.length) return null;
  const drafts = await readPageDrafts(tx, scope.subAccountId, ids);
  const pagesNow: CheckpointPage[] = ids.flatMap((id) => {
    const d = drafts.get(id);
    if (!d) return [];
    const first = !known.has(id);
    const before = first ? input.before.get(id) : undefined;
    return [{ pageId: id, title: d.title, slug: d.slug, content: d.content, ...(first && before ? { before: withoutCode(before) } : {}) }];
  });
  const version = session.version + 1;
  const [row] = await tx
    .insert(aiBuildCheckpoints)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      sessionId,
      turn: input.turn,
      version,
      summary: input.summary.trim().slice(0, 500),
      pages: pagesNow,
      assets: input.assets,
      createdBy: scope.userId,
    })
    .returning();
  await tx.update(aiBuildSessions).set({ version }).where(eq(aiBuildSessions.id, sessionId));
  return row!;
}

/** What restoring a version would do (or did): pages put back, and the records made after it (kept unless removed). */
export type RestorePlan = { version: number; pages: { pageId: string; title: string; to: "version" | "before" }[]; laterAssets: BuildAsset[]; newerPages: { pageId: string; title: string }[] };

export function planRestore(checkpoints: BuildCheckpoint[], version: number): RestorePlan & { contents: Map<string, Record<string, unknown>> } {
  if (version !== 0 && !checkpoints.some((c) => c.version === version)) throw new UserFacingError(`There is no version v${version} in this build.`);
  const contents = new Map<string, Record<string, unknown>>();
  const plan: RestorePlan = { version, pages: [], laterAssets: [], newerPages: [] };
  const latestUpTo = new Map<string, CheckpointPage>();
  for (const c of checkpoints) if (c.version <= version) for (const p of c.pages as CheckpointPage[]) latestUpTo.set(p.pageId, p);
  for (const [id, p] of latestUpTo) {
    contents.set(id, p.content);
    plan.pages.push({ pageId: id, title: p.title, to: "version" });
  }
  const seen = new Set(latestUpTo.keys());
  for (const c of checkpoints) {
    if (c.version <= version) continue;
    plan.laterAssets.push(...(c.assets as BuildAsset[]));
    for (const p of c.pages as CheckpointPage[]) {
      if (seen.has(p.pageId)) continue;
      seen.add(p.pageId);
      if (p.before) {
        contents.set(p.pageId, p.before);
        plan.pages.push({ pageId: p.pageId, title: p.title, to: "before" });
      } else plan.newerPages.push({ pageId: p.pageId, title: p.title });
    }
  }
  return { ...plan, contents };
}

/**
 * Puts every page this build touched back as it was at `version` (0: before the build). Each page's current draft is
 * kept in its own version history first (a "restore" version), so this can be undone; the live pages change only when
 * published. Records created after that version (forms, calendars, pages, funnels) are listed in the result, not
 * removed: removing them is a separate, confirmed step.
 */
export async function restoreBuildCheckpoint(tx: UserTx, subAccountId: string, sessionId: string, version: number): Promise<RestorePlan> {
  await mustBuildSession(tx, subAccountId, sessionId);
  const checkpoints = await listBuildCheckpoints(tx, subAccountId, sessionId);
  const { contents, ...plan } = planRestore(checkpoints, version);
  await tx.execute(sql`select set_config('app.page_version_force', 'on', true)`);
  try {
    for (const [pageId, content] of contents) {
      await tx
        .update(pages)
        .set({
          content: sql`(${JSON.stringify(content)}::jsonb - 'headCode' - 'bodyCode') || jsonb_strip_nulls(jsonb_build_object('headCode', ${pages.content} -> 'headCode', 'bodyCode', ${pages.content} -> 'bodyCode'))`,
        })
        .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
    }
  } finally {
    await tx.execute(sql`select set_config('app.page_version_force', '', true)`);
  }
  return plan;
}
