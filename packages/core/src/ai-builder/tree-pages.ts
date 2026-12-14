import type { UserTx } from "@asr/db";
import { UserFacingError } from "../errors";
import { getPageTree, savePageTree } from "../page-tree/server";

/**
 * Builder-blocks builds on the page builder (docs/AI-BUILDER.md "Output modes"): pages the build made with sections
 * (create_page with ready sections, a funnel template's steps) are stored as a page tree straight away, each section
 * becoming a block with the same props, so Select, update_node and the editor work on them from the first version.
 * Custom HTML pages and pages already in the tree are left as they are. Saved as the person (RLS). Returns the ids it
 * upgraded.
 */
export async function upgradeBuildPagesToTree(tx: UserTx, subAccountId: string, pageIds: readonly string[]): Promise<string[]> {
  const done: string[] = [];
  for (const id of new Set(pageIds)) {
    // An HTML page has no tree (getPageTree says so); anything else is a real error.
    const page = await getPageTree(tx, subAccountId, id).catch((e) => {
      if (e instanceof UserFacingError) return null;
      throw e;
    });
    if (!page?.upgraded) continue;
    await savePageTree(tx, subAccountId, id, page.content.root);
    done.push(id);
  }
  return done;
}
