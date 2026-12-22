import { CONTACT_FILES_BUCKET, contactFileOpensInline, getContactFile } from "@asr/core";
import { NextResponse, type NextRequest } from "next/server";
import { signedFileLink } from "@/lib/library-storage";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Opens a file on a contact (docs/CONTACTS.md "Files"): a one-minute signed link made with the person's own session
 * (storage RLS; files in R2 with its keys), for a file their own read of contact_files (RLS) lists. Images, PDFs, videos and
 * recordings open in the browser unless
 * ?download=1; everything else downloads under its name.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ subAccountId: string; contactId: string; fileId: string }> }) {
  const { subAccountId, contactId, fileId } = await params;
  await requireModule(subAccountId, "contacts");
  const file = await asUser((tx) => getContactFile(tx, subAccountId, fileId)).catch(() => null);
  if (!file || file.contactId !== contactId) return new Response("Not found", { status: 404 });
  const inline = contactFileOpensInline(file.mimeType) && req.nextUrl.searchParams.get("download") !== "1";
  let url: string | undefined;
  if (file.storage === "r2") url = await signedFileLink("library", "r2", file.path, 60, inline ? undefined : file.name);
  else url = (await (await createSupabaseServerClient()).storage.from(CONTACT_FILES_BUCKET).createSignedUrl(file.path, 60, inline ? undefined : { download: file.name })).data?.signedUrl;
  if (!url) return new Response("Not found", { status: 404 });
  return NextResponse.redirect(url, { status: 302, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
