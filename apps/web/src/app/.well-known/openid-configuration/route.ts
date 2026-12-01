import { authServerMetadata, json, originOf, preflight } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";
/** Some AI apps look here instead of /.well-known/oauth-authorization-server. */
export const GET = (request: Request) => json(authServerMetadata(originOf(request)));
export const OPTIONS = preflight;
