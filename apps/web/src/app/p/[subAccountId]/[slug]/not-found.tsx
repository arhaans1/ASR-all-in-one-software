import { getPublishedPageForVisitor } from "@asr/core";
import { NOT_FOUND_PAGE_HEADER } from "@asr/core/site-redirects";
import { getDatabase, withAnon } from "@asr/db";
import { headers } from "next/headers";
import { PublishedPageBody } from "@/components/page/published-page";
import AppNotFound from "../../../not-found";

/**
 * Nothing at this address. On a client's domain with its own 404 page (Domains → Redirects & SEO), the proxy names
 * that page in a request header and it shows here, still with status 404; otherwise the standard page.
 */
export default async function PageNotFound() {
  const value = (await headers()).get(NOT_FOUND_PAGE_HEADER) ?? "";
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([a-z0-9-]{1,64})$/.exec(value);
  const page = m ? await withAnon(getDatabase(), (tx) => getPublishedPageForVisitor(tx, m[1]!, m[2]!, null)).catch(() => null) : null;
  if (!page || page.content.html) return <AppNotFound />;
  return (
    <>
      <title>{page.content.seo.title || `${page.title} · ${page.businessName}`}</title>
      <meta name="robots" content="noindex" />
      <link rel="icon" href="/site-icon" />
      <PublishedPageBody subAccountId={m![1]!} page={page} thankYou={null} />
    </>
  );
}
