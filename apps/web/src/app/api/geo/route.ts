import { countryFromHeader } from "@asr/core/phone";

export const dynamic = "force-dynamic";

/** The visitor's country (from the hosting provider's header), for phone fields. India if unknown. */
export function GET(request: Request) {
  return Response.json({ country: countryFromHeader(request.headers.get("x-vercel-ip-country")) }, { headers: { "cache-control": "private, max-age=3600" } });
}
