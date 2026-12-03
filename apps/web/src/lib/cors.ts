/**
 * CORS for the public form endpoints. Forms run in pop-ups and embeds on outside sites and inside sandboxed website
 * pages (an opaque origin), so any origin may call them; no cookies are read cross-site (credentials aren't allowed
 * with "*"), and the page sends the visit's tracking in the body.
 */
export const PUBLIC_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
} as const;

export function corsPreflight() {
  return new Response(null, { status: 204, headers: PUBLIC_CORS });
}
