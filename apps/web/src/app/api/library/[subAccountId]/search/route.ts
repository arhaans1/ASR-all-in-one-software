import { listLibraryNatives, searchLibraryFiles, UserFacingError } from "@asr/core";
import { libraryDocAccess } from "@/lib/docs";
import { asUser, requireMediaLibrary } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Library's search (docs/SHEETS.md "In the Library"): `?q=` matches file names, and the titles and text of docs and
 * sheets, in every folder (live ones only). Read as the signed-in person: row-level security decides what they see.
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  if (!UUID.test(subAccountId)) return Response.json({ error: "Not found." }, { status: 404 });
  try {
    const ctx = await requireMediaLibrary(subAccountId);
    const docs = libraryDocAccess(ctx);
    const found = q
      ? await asUser(async (tx) => ({ files: await searchLibraryFiles(tx, subAccountId, q), natives: docs ? await listLibraryNatives(tx, subAccountId, { query: q }) : [] }))
      : { files: [], natives: [] };
    return Response.json(found, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
