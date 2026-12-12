import { appManifest, parseAppManifestQuery } from "@asr/core";
import { manifestResponse } from "@/lib/pwa";

/**
 * The team app's manifest in the brand its link names (docs/ARCHITECTURE.md "Installed app branding"): the agency and
 * client-account screens link it with their agency's name, logo and colour (browsers fetch manifests without cookies);
 * the plain link is the platform's own branding.
 */
export function GET(request: Request) {
  return manifestResponse(appManifest(parseAppManifestQuery(new URL(request.url).searchParams)));
}
