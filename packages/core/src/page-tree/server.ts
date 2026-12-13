// Reading and saving a page's tree (content v2) as the signed-in person (RLS applies through the UserTx). Saving goes
// through savePageContent, so versions (the page_versions trigger), global sections and the paid VSL rules keep working.

import type { UserTx } from "@asr/db";
import { UserFacingError } from "../errors";
import { isHtmlPage } from "../page-schema";
import { getPage, savePageContent } from "../pages";
import { readContentV2, TreeOpError, withTree } from "./ops";
import type { PageNode } from "./types";

export type PageTree = {
  id: string;
  title: string;
  slug: string;
  /** The page's draft as content v2 (v1 pages are upgraded here; stored as v2 on their next save). */
  content: ReturnType<typeof readContentV2>;
  /** Stored content was v1 (sections only). */
  upgraded: boolean;
  publishedAt: Date | null;
  liveInSync: boolean;
  contentIssues: string[];
};

export async function getPageTree(tx: UserTx, subAccountId: string, pageId: string): Promise<PageTree | null> {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) return null;
  if (isHtmlPage(page.content)) throw new UserFacingError("That's a website (HTML) page: it has no page tree. Use update_website_page.");
  const upgraded = page.content.version !== 2;
  return {
    id: page.id,
    title: page.title,
    slug: page.slug,
    content: readContentV2(page.content),
    upgraded,
    publishedAt: page.publishedAt,
    liveInSync: page.liveInSync,
    contentIssues: page.contentIssues,
  };
}

/** Saves a new tree as the page's draft (the rest of the content is kept). Returns the tree as stored. */
export async function savePageTree(tx: UserTx, subAccountId: string, pageId: string, root: PageNode[], opts: { editedGlobals?: string[] } = {}): Promise<PageNode[]> {
  const page = await getPageTree(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  let content;
  try {
    content = withTree({ ...page.content, headCode: undefined, bodyCode: undefined }, root);
  } catch (e) {
    if (e instanceof TreeOpError) throw new UserFacingError(e.message);
    const first = (e as { issues?: { message?: string }[] }).issues?.[0]?.message;
    throw new UserFacingError(first ? `The page can't be saved: ${first}` : "The page can't be saved: part of it isn't valid.");
  }
  const saved = await savePageContent(tx, subAccountId, pageId, content, opts);
  return saved.root ?? content.root!;
}

/**
 * Changes a page's tree with one of the ops (ops.ts) and saves it: read, apply, check, save. Errors from the op become
 * messages for people.
 */
export async function changePageTree<T extends { root: PageNode[] } | PageNode[]>(
  tx: UserTx,
  subAccountId: string,
  pageId: string,
  change: (root: PageNode[]) => T,
): Promise<{ root: PageNode[]; result: T }> {
  const page = await getPageTree(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  let result: T;
  try {
    result = change(page.content.root);
  } catch (e) {
    if (e instanceof TreeOpError) throw new UserFacingError(e.message);
    throw e;
  }
  const next = Array.isArray(result) ? result : result.root;
  const root = await savePageTree(tx, subAccountId, pageId, next);
  return { root, result };
}
