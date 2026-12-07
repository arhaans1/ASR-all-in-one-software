import { countdownGif, parseCountdownQuery } from "@asr/core/email-countdown";

/**
 * The email countdown timer's picture (docs/EMAIL-TEMPLATES.md "Countdown timer"): drawn each time the email is
 * opened, so it's never cached. Public; it reads nothing but its own link.
 */
export async function GET(request: Request) {
  const img = parseCountdownQuery(new URL(request.url).searchParams);
  if (!img) return new Response("Not found", { status: 404 });
  const gif = await countdownGif(img);
  return new Response(new Uint8Array(gif), {
    headers: { "content-type": "image/gif", "cache-control": "no-store, no-cache, must-revalidate, max-age=0", expires: "0" },
  });
}
