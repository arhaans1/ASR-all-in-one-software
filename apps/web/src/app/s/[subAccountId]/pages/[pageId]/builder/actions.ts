"use server";

import { listPages, savePageContent, saveSectionTemplate, type PageContent } from "@asr/core";
import type { PageNode } from "@asr/core/page-tree/types";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/**
 * Saves the page builder's draft (docs/FUNNELS.md "Page builder"), as the person (RLS). `editedGlobals`: the global
 * sections changed here; copies of others changed elsewhere come back in `root` when they were stale.
 */
export async function saveTreeAction(subAccountId: string, pageId: string, content: PageContent, editedGlobals: string[] = []): Promise<DataResult<{ root: PageNode[] | null }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    // The page's tracking code is saved from its own screen; the editor's copy may be stale.
    const { headCode: _h, bodyCode: _b, ...rest } = content;
    const saved = await asUser((tx) => savePageContent(tx, subAccountId, pageId, rest, { editedGlobals: editedGlobals.slice(0, 40) }));
    return { root: saved.root ?? null };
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
