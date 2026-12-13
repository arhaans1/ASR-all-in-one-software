import type { ResolvedSiteChrome } from "@asr/core";
import type { PageContent } from "@asr/core/page-schema";
import { FormFontLinks } from "@/components/forms/font-links";
import { PageRenderer } from "@/components/page/page-renderer";
import { SiteFooter, SiteHeader } from "@/components/site-chrome-view";

/**
 * A published page built from sections, light (docs/FUNNELS.md "Speed"): the app's own PageRenderer built with Preact
 * instead of React (scripts/build-form-lite.mjs), so the page loads a small script instead of the whole Next.js app.
 * The server renders it to HTML (server.tsx, lib/page-lite-document.ts) and the browser takes over that HTML (entry.tsx).
 */
export type LitePageData = {
  content: PageContent;
  businessName: string;
  forms: Parameters<typeof PageRenderer>[0]["forms"];
  calendars: Parameters<typeof PageRenderer>[0]["calendars"];
  checkouts: Parameters<typeof PageRenderer>[0]["checkouts"];
  reviews: Parameters<typeof PageRenderer>[0]["reviews"];
  vsl: Parameters<typeof PageRenderer>[0]["vsl"];
  images?: Parameters<typeof PageRenderer>[0]["images"];
  /** The header menu and footer of the published website the page is in (docs/FUNNELS.md "Websites"). */
  chrome?: ResolvedSiteChrome | null;
};

export function LitePage({ data }: { data: LitePageData }) {
  // Page and form fonts come with the document, from this site (lib/page-lite-document.ts): no Google <link>s.
  return (
    <FormFontLinks.Provider value={false}>
      {data.chrome ? <SiteHeader chrome={data.chrome} /> : null}
      <PageRenderer content={data.content} businessName={data.businessName} forms={data.forms} calendars={data.calendars} checkouts={data.checkouts} reviews={data.reviews} vsl={data.vsl} images={data.images} fontLinks={false} plainFooter={!data.chrome} />
      {data.chrome ? <SiteFooter chrome={data.chrome} /> : null}
    </FormFontLinks.Provider>
  );
}
