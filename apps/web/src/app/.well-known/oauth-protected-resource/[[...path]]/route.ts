import { json, originOf, preflight, resourceMetadata } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";
/** /.well-known/oauth-protected-resource and /.well-known/oauth-protected-resource/api/mcp */
export const GET = (request: Request) => json(resourceMetadata(originOf(request)));
export const OPTIONS = preflight;
