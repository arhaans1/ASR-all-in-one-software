import { listLibraryFilesPage, listLibraryNatives, UserFacingError } from "@asr/core";
import { libraryDocAccess } from "@/lib/docs";
import { asUser, requireMediaLibrary } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One page of a Library folder's files (JSON), for the browser's tab and folder switches and "Load more"
 * (docs/ONBOARDING-REVAMP.md §4). `?f=<folder id>` or `?f=unfiled`, or `?archived=1`; `?before=` is the previous page's
 * `next`. Read as the signed-in person: row-level security decides which files they see.
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const q = new URL(request.url).searchParams;
  const f = q.get("f");
  const archived = q.get("archived") === "1";
  if (!UUID.test(subAccountId) || (!archived && f !== "unfiled" && !(f && UUID.test(f)))) return Response.json({ error: "Pass ?f=<folder id>, ?f=unfiled or ?archived=1." }, { status: 400 });
  try {
    // The access check and the read run side by side (one round trip fewer); the read is RLS-bound either way. The
    // first page also has the folder's docs and sheets (row-level security: none without Docs).
    const before = q.get("before");
    const where = { folderId: archived || f === "unfiled" ? null : f, archived };
    const [ctx, page] = await Promise.all([
      requireMediaLibrary(subAccountId),
      asUser(async (tx) => {
        const files = await listLibraryFilesPage(tx, subAccountId, { ...where, before });
        return before ? files : { ...files, natives: await listLibraryNatives(tx, subAccountId, where) };
      }),
    ]);
    const body = libraryDocAccess(ctx) ? page : { files: page.files, next: page.next };
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
