import "server-only";
import { communityImageStore, pendingStoredFiles, postStoredFiles, removeCommunityFiles, removeCommunityImage } from "@asr/core";
import { portalService } from "@/lib/learn";

/**
 * Removing a deleted post's stored images and files (docs/COMMUNITY.md "Rich posts"). Not a server action: the delete
 * actions read the list (as the member, who must be the author or a moderator) before the delete and clean up after.
 */
export async function storedPostFiles(subAccountId: string, contactId: string, kind: "post" | "pending", id: string) {
  return portalService((tx) => (kind === "post" ? postStoredFiles(tx, subAccountId, contactId, id) : pendingStoredFiles(tx, subAccountId, contactId, id))).catch(() => null);
}

export async function cleanUpPostFiles(subAccountId: string, files: { images: string[]; files: string[] } | null | undefined) {
  if (!files) return;
  const imageStore = communityImageStore();
  for (const url of files.images ?? []) await removeCommunityImage(url, subAccountId, imageStore);
  await removeCommunityFiles(files.files ?? [], subAccountId);
}
