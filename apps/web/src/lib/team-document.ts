import "server-only";
import { documentSnapshot, filledDocument, getDocument, type PublicDocument } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { asUser } from "./session";

/**
 * A document as its client will see it, for the team (its preview and PDF), drafts included with their merge fields filled:
 * only after the person's own read of it (RLS).
 */
export async function teamDocument(subAccountId: string, documentId: string): Promise<PublicDocument | null> {
  const own = await asUser(async (tx) => {
    const doc = await getDocument(tx, subAccountId, documentId);
    return doc && { id: doc.id, filled: doc.status === "draft" ? await filledDocument(tx, doc) : null };
  });
  const doc = own ? await withService(getDatabase(), (tx) => documentSnapshot(tx, own.id)) : null;
  return doc && { ...doc, ...own!.filled };
}
