import "server-only";
import { headers } from "next/headers";
import { isOwnClientDomain, requestHost } from "@/lib/hosts";

/**
 * Where a client account's blog lives for this request: /blog on the account's own domain (the proxy rewrites it to
 * /b/<account>), /b/<account> on the app's addresses. `base` is for links on the page, `absolute` for the feed and
 * canonical links.
 */
export async function blogBase(subAccountId: string) {
  const h = await headers();
  const host = requestHost(h);
  const own = await isOwnClientDomain(host, subAccountId);
  const proto = (h.get("x-forwarded-proto") ?? "https").split(",")[0]!.trim();
  const base = own ? "/blog" : `/b/${subAccountId}`;
  return { own, base, absolute: `${own ? "https" : proto}://${host}${base}` };
}

/** "7 Dec 2026" in the account's time zone. */
export function blogDate(iso: string, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone }).format(new Date(iso));
  } catch {
    return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(iso));
  }
}
