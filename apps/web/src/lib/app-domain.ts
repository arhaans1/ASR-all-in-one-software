import "server-only";
import { resolveAppDomain, type AppDomainBrand } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { appMainOrigin, isPagesHost } from "./pages-origin";
import { purgePublicCache } from "./public-cache";
import { withDeadline } from "./with-deadline";

/** One tag for every agency's look on its own address: they change rarely, and all are cheap to read again. */
const APP_DOMAIN_TAG = "app-domain-brand";
const APP_DOMAIN_SECONDS = 300;
/** The sign-in page doesn't wait longer than this for an agency's look: it opens with ASR's own instead. */
const APP_DOMAIN_WAIT_MS = 2000;

/** Hosts that are never an agency's own address, known without asking the database. */
function neverAnAgencys(host: string) {
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".vercel.app") || isPagesHost(host)) return true;
  const main = appMainOrigin();
  return !!main && new URL(main).hostname.toLowerCase() === host;
}

/**
 * The agency whose app domain this host is, for the sign-in page (docs/ARCHITECTURE.md "The sign-in page and the
 * database"). The app's main address never asks the database. Any other host's answer is kept for 5 minutes for every
 * server instance, asked for once per request, and dropped as soon as an agency saves its look or domain
 * (purgeAppDomainBrands). A slow or failing database gives null, which isn't kept.
 */
export const appDomainBrand = cache(async (host: string): Promise<AppDomainBrand | null> => {
  if (neverAnAgencys(host)) return null;
  const read = unstable_cache(async () => withAnon(getDatabase(), (tx) => resolveAppDomain(tx, host)), ["app-domain-brand", host], { tags: [APP_DOMAIN_TAG], revalidate: APP_DOMAIN_SECONDS });
  return withDeadline(read(), APP_DOMAIN_WAIT_MS).catch(() => null);
});

/** After an agency's name, logo, colour or app domain changed: its sign-in page shows it on the next visit. */
export const purgeAppDomainBrands = () => purgePublicCache([APP_DOMAIN_TAG]);
