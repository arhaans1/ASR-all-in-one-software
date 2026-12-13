import "server-only";
import { headers } from "next/headers";
import { PORTAL_HEADER } from "@/lib/edge-routes";

/**
 * Where the member portal's pages live for this visit: "" on the account's own portal domain (the proxy says so,
 * docs/COURSES.md "Portal domain"), else "/learn/<account>". Links are `${base}/courses…`; the home page is `portalHome`.
 */
export async function portalBase(subAccountId: string): Promise<string> {
  return (await headers()).get(PORTAL_HEADER) === subAccountId ? "" : `/learn/${subAccountId}`;
}

/** The portal's home ("/" on its domain), with an optional query string ("?signedout=1"). */
export const portalHome = (base: string, query = "") => `${base || "/"}${query}`;
