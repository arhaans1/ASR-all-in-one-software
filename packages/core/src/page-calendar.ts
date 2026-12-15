// Whether a page has a booking calendar on it (docs/CALENDARS.md "Booking calendar in a funnel"). Pure, browser-safe.
import { isHtmlPage, readPageContent, type PageContent } from "./page-schema";

/** A custom page's own booking form (docs/CUSTOM-PAGES.md "Booking from your own design"). */
export const HTML_BOOKING_FORM = /\bdata-asr-booking\s*=/i;

/** A custom page that shows a calendar's booking page in a frame (`<iframe src="…/book/<calendar id>?embed=1">`). */
export const HTML_BOOKING_FRAME = /<iframe\b[^>]*?\bsrc\s*=\s*["']?[^"'\s>]*\/book\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * True when the page shows a calendar people book in on the page itself: a Booking section, a custom page's booking
 * form, or the booking page in a frame. A "Book a call" pop-up doesn't count: the page's forms still lead on from it.
 * `content` is a page's stored content (any version) or its parsed content.
 */
export function pageShowsCalendar(content: unknown): boolean {
  if (!content || typeof content !== "object") return false;
  const html = (content as { html?: unknown }).html;
  if (typeof html === "string") return HTML_BOOKING_FORM.test(html) || HTML_BOOKING_FRAME.test(html);
  let parsed: PageContent;
  try {
    parsed = readPageContent(content).content;
  } catch {
    return false;
  }
  if (isHtmlPage(parsed)) return HTML_BOOKING_FORM.test(parsed.html ?? "") || HTML_BOOKING_FRAME.test(parsed.html ?? "");
  return parsed.sections.some((s) => s.type === "booking" && !!s.calendarId);
}
