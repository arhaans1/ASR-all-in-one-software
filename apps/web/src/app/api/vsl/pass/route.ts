import { getPublishedPage } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { clientDomainAccount, requestHost } from "@/lib/hosts";
import { cleanPagePath, vslTokenRedirect } from "@/lib/vsl-pass";

export const dynamic = "force-dynamic";

/**
 * The paid VSL watch page's pass for pages the Next.js page renders (/p, which can't set cookies): `s` the account, `p`
 * the page's address, and the visit's own query (?v= or ?asr_ty=). With access: the watch pass is set and the browser
 * goes back to the page without the token (lib/vsl-pass.ts). Without: back to the page without the token (locked).
 */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const subAccountId = query.get("s") ?? "";
  const slug = query.get("p") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId) || !/^[a-z0-9-]{1,64}$/.test(slug)) return new Response("Not found", { status: 404 });
  const host = requestHost(request.headers);
  const clientDomain = (await clientDomainAccount(host).catch(() => null)) === subAccountId;
  const page = await withAnon(getDatabase(), (tx) => getPublishedPage(tx, subAccountId, slug)).catch(() => null);
  const rest = new URLSearchParams(query);
  rest.delete("s");
  rest.delete("p");
  if (page && !page.content.html && page.content.sections.some((s) => s.type === "vsl_watch")) {
    const moved = await vslTokenRedirect({ search: rest, host, pageId: page.id, subAccountId, slug, clientDomain });
    if (moved) return moved;
  }
  rest.delete("v");
  rest.delete("asr_ty");
  const qs = rest.toString();
  return new Response(null, { status: 303, headers: { location: `${cleanPagePath(subAccountId, slug, clientDomain)}${qs ? `?${qs}` : ""}`, "cache-control": "no-store" } });
}
