import { BOOKING_SCRIPT } from "@asr/core";

export const dynamic = "force-static";

/**
 * The booking script for custom pages (docs/CUSTOM-PAGES.md "Booking from your own design"): booking forms in the page's
 * own design and the visitor's name from a contact link. Served on the app's address and on clients' own domains; it
 * calls back to the address it was loaded from. Public, cached for 5 minutes.
 */
export function GET() {
  return new Response(BOOKING_SCRIPT, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=300, s-maxage=300",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    },
  });
}
