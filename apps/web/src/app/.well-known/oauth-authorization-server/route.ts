import { authServerMetadata, json, originOf, preflight } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";
export const GET = (request: Request) => json(authServerMetadata(originOf(request)));
export const OPTIONS = preflight;
