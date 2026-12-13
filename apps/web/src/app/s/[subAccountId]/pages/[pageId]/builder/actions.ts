"use server";

import { createGlobalNode, deleteGlobalSection, deleteSectionTemplate, listPages, pageTreeStamp, renameGlobalSection, renameSectionTemplate, savePageContent, saveSectionTemplate, type PageContent } from "@asr/core";
import type { PageNode } from "@asr/core/page-tree/types";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/**
 * Saves the page builder's draft (docs/FUNNELS.md "Page builder"), as the person (RLS). `editedGlobals`: the global
 * sections changed here; copies of others changed elsewhere come back in `root` when they were stale.
 * `base`: the tree's fingerprint (treeStamp) when the builder last read or saved it. If the stored page changed since
 * (another tab, a teammate, MCP or the AI), nothing is saved and `conflict` is true, unless `force`. `stamp` is the
 * saved tree's fingerprint, the base for the next save.
 */
export async function saveTreeAction(
  subAccountId: string,
  pageId: string,
  content: PageContent,
  editedGlobals: string[] = [],
  opts: { base?: string; force?: boolean } = {},
): Promise<DataResult<{ root: PageNode[] | null; stamp: string | null; conflict?: true }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    // The page's tracking code is saved from its own screen; the editor's copy may be stale.
    const { headCode: _h, bodyCode: _b, ...rest } = content;
    return asUser(async (tx) => {
      if (opts.base && !opts.force) {
        const now = await pageTreeStamp(tx, subAccountId, pageId);
        if (now && now !== opts.base) return { root: null, stamp: null, conflict: true as const };
      }
      const saved = await savePageContent(tx, subAccountId, pageId, rest, { editedGlobals: editedGlobals.slice(0, 40) });
      return { root: saved.root ?? null, stamp: await pageTreeStamp(tx, subAccountId, pageId) };
    });
  });
}

/** The stored page tree's fingerprint (after a change made on the server, such as Make global). */
export async function pageStampAction(subAccountId: string, pageId: string): Promise<DataResult<string | null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    return asUser((tx) => pageTreeStamp(tx, subAccountId, pageId));
  });
}

/** The account's section pages, for the builder's page switcher. */
export async function builderPagesAction(subAccountId: string): Promise<DataResult<{ id: string; title: string; slug: string; live: boolean }[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    const list = await asUser((tx) => listPages(tx, subAccountId));
    return list.filter((p) => !p.isHtml).map((p) => ({ id: p.id, title: p.title, slug: p.slug, live: p.publishedAt !== null }));
  });
}

export type TemplateItem = { id: string; name: string; label: string; node: PageNode };

/** Saves a part of the page as a template (docs/FUNNELS.md "Saved sections"), as the person (RLS). */
export async function saveTemplateAction(subAccountId: string, name: string, node: PageNode): Promise<DataResult<TemplateItem>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    const t = await asUser((tx) => saveSectionTemplate(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, name, node));
    return { id: t.id, name: t.name, label: t.label, node: t.node };
  });
}

/** Renames a saved section: a template or a global section (docs/FUNNELS.md "Saved sections"), as the person (RLS). */
export async function renameSavedAction(subAccountId: string, kind: "global" | "template", id: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => (kind === "global" ? renameGlobalSection(tx, subAccountId, id, name) : renameSectionTemplate(tx, subAccountId, id, name)));
    return null;
  });
}

/**
 * Deletes a saved section, as the person (RLS). A global section's pages keep their copies as their own; returns how
 * many pages used it (0 for a template, whose copies were never linked).
 */
export async function deleteSavedAction(subAccountId: string, kind: "global" | "template", id: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    return asUser(async (tx) => {
      if (kind === "global") return deleteGlobalSection(tx, subAccountId, id);
      await deleteSectionTemplate(tx, subAccountId, id);
      return 0;
    });
  });
}

export type GlobalNodeItem = { id: string; name: string; label: string; node: PageNode; pageCount: number };

/**
 * Makes one of the builder's own parts (a section, row, column or element) a global section (docs/FUNNELS.md "Saved
 * sections"), as the person (RLS). The page must be saved with it first. Returns the global section's id.
 */
export async function createGlobalNodeAction(subAccountId: string, pageId: string, nodeId: string, name: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    return asUser((tx) => createGlobalNode(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, pageId, nodeId, name));
  });
}
