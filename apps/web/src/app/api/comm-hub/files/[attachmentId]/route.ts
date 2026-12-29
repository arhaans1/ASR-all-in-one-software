import { chatFileStore, getCommAttachment, opensInline } from "@asr/core";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Opens a chat file (docs/COMM-HUB.md "Files"): only after the signed-in person's own read of the attachment passed
 * RLS. A client chat's images and videos go to their public address; documents and internal chats' files to a 10-minute
 * signed link. Types a browser doesn't show in place (CSV, text, ZIP, Office) always download. A file deleted from the Library says so.
 */
export async function GET(request: Request, { params }: { params: Promise<{ attachmentId: string }> }) {
  const { attachmentId } = await params;
  if (!UUID.test(attachmentId)) return new Response("Not found", { status: 404 });
  const file = await asUser((tx) => getCommAttachment(tx, attachmentId));
  if (!file) return new Response("Not found", { status: 404 });
  if (file.removed) return new Response("This file was removed from the Library.", { status: 410, headers: { "content-type": "text/plain; charset=utf-8" } });
  const download = new URL(request.url).searchParams.get("download") === "1" || !opensInline(file.mime);
  const url = await chatFileStore().link(file, { download });
  return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, max-age=300" } });
}
