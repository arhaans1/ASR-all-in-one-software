"use server";

import {
  AI_PROVIDERS,
  buildLaterRecords,
  removeBuildLaterRecords,
  createBuildSession,
  deleteBuildSession,
  docxBriefText,
  getPage,
  isHtmlPage,
  latestPageSession,
  listBuildCheckpoints,
  mustBuildSession,
  pageChatHistory,
  pageNodePath,
  pagePreviewToken,
  planRestore,
  restoreBuildCheckpoint,
  updateBuildSession,
  UserFacingError,
  type AiProvider,
  type LaterRecord,
  type LaterRecordKind,
  type PageChatLine,
  type RestorePlan,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { requestOrigin, runDataAction, type DataResult } from "@/lib/actions";
import { purgeAccountPages } from "@/lib/public-cache";
import { asUser, requireModule } from "@/lib/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function scopeOf(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  return { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
}

/** Starts a build (docs/AI-BUILDER.md), optionally about an existing funnel or page. */
export async function startBuildAction(
  subAccountId: string,
  input: { targetKind?: "funnel" | "website" | "page"; targetId?: string; mode?: "html" | "blocks"; title?: string },
): Promise<DataResult<{ id: string }>> {
  return runDataAction(async () => {
    const scope = await scopeOf(subAccountId);
    const session = await asUser((tx) => createBuildSession(tx, scope, { targetKind: input.targetKind, targetId: input.targetId, mode: input.mode, title: input.title?.slice(0, 120) }));
    revalidatePath(`/s/${subAccountId}/build`);
    return { id: session.id };
  });
}

/**
 * The text of a Word document attached to a Build with AI message as a brief (docs/AI-BUILDER.md): read in memory
 * after the person's own Funnels access check, nothing stored. The text goes into the message.
 */
export async function briefTextAction(subAccountId: string, form: FormData): Promise<DataResult<{ name: string; text: string; truncated: boolean }>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    const file = form.get("file");
    if (!(file instanceof File) || !/\.docx$/i.test(file.name)) throw new UserFacingError("Attach a Word document (.docx).");
    const { text, truncated } = await docxBriefText(new Uint8Array(await file.arrayBuffer()));
    return { name: file.name.slice(0, 120), text, truncated };
  });
}

/** The page editor AI chat's recent messages (docs/AI-BUILDER.md "In the page editor"), read as the person. */
export async function pageChatHistoryAction(subAccountId: string, pageId: string): Promise<DataResult<{ sessionId: string | null; lines: PageChatLine[] }>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!UUID.test(pageId)) throw new UserFacingError("Pick a page.");
    return asUser((tx) => pageChatHistory(tx, subAccountId, pageId));
  });
}

/**
 * The page builder's AI panel (docs/AI-BUILDER.md "In the page editor"): the latest chat about this page, else a new
 * one, in the page's own mode. Read and written as the person (RLS).
 */
export async function pageChatAction(subAccountId: string, pageId: string): Promise<DataResult<{ id: string }>> {
  return runDataAction(async () => {
    const scope = await scopeOf(subAccountId);
    if (!UUID.test(pageId)) throw new UserFacingError("Pick a page.");
    return asUser(async (tx) => {
      const page = await getPage(tx, subAccountId, pageId);
      if (!page) throw new UserFacingError("That page no longer exists.");
      const mode = isHtmlPage(page.content) ? "html" : "blocks";
      const last = await latestPageSession(tx, subAccountId, pageId);
      if (last) {
        if (last.mode !== mode) await updateBuildSession(tx, subAccountId, last.id, { mode });
        return { id: last.id };
      }
      const created = await createBuildSession(tx, scope, { targetKind: "page", targetId: pageId, mode, title: `Edit ${page.title}`.slice(0, 120) });
      return { id: created.id };
    });
  });
}

/** Which of the account's AI keys the build uses (its provider; the key's own model). */
export async function setBuildProviderAction(subAccountId: string, sessionId: string, provider: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (provider !== null && !(provider in AI_PROVIDERS)) throw new UserFacingError("Unknown AI provider.");
    await asUser((tx) => updateBuildSession(tx, subAccountId, sessionId, { provider: (provider as AiProvider | null) ?? null, model: null }));
    return null;
  });
}

export async function setBuildModeAction(subAccountId: string, sessionId: string, mode: "html" | "blocks"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (mode !== "html" && mode !== "blocks") throw new UserFacingError("Unknown mode.");
    await asUser((tx) => updateBuildSession(tx, subAccountId, sessionId, { mode }));
    return null;
  });
}

export async function renameBuildAction(subAccountId: string, sessionId: string, title: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!title.trim()) throw new UserFacingError("Give the build a name.");
    await asUser((tx) => updateBuildSession(tx, subAccountId, sessionId, { title }));
    revalidatePath(`/s/${subAccountId}/build`);
    return null;
  });
}

/** Deletes the chat and its versions; the pages, forms and funnels it made stay. */
export async function deleteBuildAction(subAccountId: string, sessionId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    await asUser((tx) => deleteBuildSession(tx, subAccountId, sessionId));
    revalidatePath(`/s/${subAccountId}/build`);
    return null;
  });
}

/**
 * Puts every page the build touched back to version `version` (0: as before the build). Records made after it are
 * listed in the reply, not deleted.
 */
export async function restoreBuildVersionAction(subAccountId: string, sessionId: string, version: number): Promise<DataResult<RestorePlan>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!Number.isInteger(version) || version < 0) throw new UserFacingError("Pick a version.");
    return asUser(async (tx) => {
      const session = await mustBuildSession(tx, subAccountId, sessionId);
      if (session.status === "running" && Date.now() - session.updatedAt.getTime() < 6 * 60_000) throw new UserFacingError("Wait for the build to finish its current message first.");
      return restoreBuildCheckpoint(tx, subAccountId, sessionId, version);
    });
  });
}

/** Where a block picked with Select sits on a builder page ("Section › Headline"), for the selection chip. */
export async function selectedNodePathAction(subAccountId: string, pageId: string, nodeId: string): Promise<DataResult<string[] | null>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!UUID.test(pageId) || !/^[A-Za-z0-9_-]{1,64}$/.test(nodeId)) return null;
    return asUser((tx) => pageNodePath(tx, subAccountId, pageId, nodeId));
  });
}

/** The records the build made after a version that still exist, with what uses them (docs/AI-BUILDER.md "Restoring"). */
export async function buildLaterRecordsAction(subAccountId: string, sessionId: string, version: number): Promise<DataResult<LaterRecord[]>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!UUID.test(sessionId) || !Number.isInteger(version) || version < 0) throw new UserFacingError("Pick a version.");
    return asUser((tx) => buildLaterRecords(tx, subAccountId, sessionId, version));
  });
}

/**
 * Deletes the records the person ticked among those made after a version (each kind with the app's own delete, as the
 * person: RLS). Records in use go only with `confirmInUse`, after the person confirmed them by name.
 */
export async function removeBuildRecordsAction(
  subAccountId: string,
  sessionId: string,
  version: number,
  picked: { kind: LaterRecordKind; id: string }[],
  confirmInUse: boolean,
): Promise<DataResult<{ removed: LaterRecord[]; kept: (LaterRecord & { reason: string })[] }>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!UUID.test(sessionId) || !Number.isInteger(version) || version < 0 || !Array.isArray(picked) || picked.length > 50) throw new UserFacingError("Pick what to delete.");
    const list = picked.filter((p) => UUID.test(p.id) && ["funnel", "website", "page", "form", "calendar", "product"].includes(p.kind));
    const result = await asUser((tx) => removeBuildLaterRecords(tx, subAccountId, sessionId, version, list, { confirmInUse: confirmInUse === true }));
    // A deleted live page leaves the edge cache too.
    if (result.removed.some((r) => r.kind === "page" || r.kind === "website" || r.kind === "funnel")) purgeAccountPages(subAccountId);
    if (result.removed.length) for (const path of ["build", "forms", "calendars", "pages", "funnels", "websites", "payments"]) revalidatePath(`/s/${subAccountId}/${path}`);
    return result;
  });
}

/** A page's HTML in two versions of the build (Compare; 0: before the build). Custom HTML pages only. */
export async function compareBuildVersionAction(
  subAccountId: string,
  sessionId: string,
  from: number,
  to: number,
  pageId: string,
): Promise<DataResult<{ kind: "html" | "page"; before: string | null; after: string | null }>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!UUID.test(pageId) || !UUID.test(sessionId) || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 1) throw new UserFacingError("Pick a version and a page.");
    const checkpoints = await asUser((tx) => listBuildCheckpoints(tx, subAccountId, sessionId));
    const at = (v: number) => planRestore(checkpoints, v).contents.get(pageId) ?? null;
    const [before, after] = [at(from), at(to)];
    // Custom HTML pages: their HTML, shown in a sandbox. Builder pages: the version preview's address, rendered by the
    // app as the published page would be (app/preview/[subAccountId]/[pageId]/version).
    if (typeof (after ?? before)?.html === "string")
      return { kind: "html" as const, before: typeof before?.html === "string" ? before.html : null, after: typeof after?.html === "string" ? after.html : null };
    const src = (v: number, c: Record<string, unknown> | null) => (c ? `/preview/${subAccountId}/${pageId}/version?s=${sessionId}&v=${v}` : null);
    return { kind: "page" as const, before: src(from, before), after: src(to, after) };
  });
}

/** A link to a page's draft for people without a sign-in (24 hours), like MCP get_preview_link. */
export async function shareBuildPreviewAction(subAccountId: string, pageId: string, kind: "html" | "sections"): Promise<DataResult<{ url: string; expiresAt: string }>> {
  return runDataAction(async () => {
    await scopeOf(subAccountId);
    if (!UUID.test(pageId)) throw new UserFacingError("Pick a page.");
    // Only a page this person can read gets a link (RLS).
    const page = await asUser((tx) => getPage(tx, subAccountId, pageId));
    if (!page) throw new UserFacingError("That page no longer exists.");
    const { token, expiresAt } = pagePreviewToken(page.id, 24);
    const path = kind === "html" ? `/preview/${subAccountId}/${page.id}/html` : `/preview/${subAccountId}/${page.id}`;
    return { url: `${await requestOrigin()}${path}?pt=${encodeURIComponent(token)}`, expiresAt: expiresAt.toISOString() };
  });
}
