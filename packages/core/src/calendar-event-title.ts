/**
 * The title of the event made for a booking in a connected Google or Outlook calendar, and of its Zoom meeting
 * (docs/CALENDARS.md "Event title"). A calendar can set its own with these fields; without one it's
 * "<calendar name>: <contact name>".
 */
export const EVENT_TITLE_FIELDS = [
  { key: "contact.name", label: "Contact's name" },
  { key: "contact.first_name", label: "First name" },
  { key: "contact.last_name", label: "Last name" },
  { key: "contact.email", label: "Email" },
  { key: "contact.phone", label: "Phone" },
  { key: "calendar.name", label: "Calendar name" },
] as const;

export type EventTitleBooking = {
  calendar_name: string;
  contact_name: string | null;
  contact_first_name?: string | null;
  contact_last_name?: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  event_title?: string | null;
};

/** The event's title, at most 200 characters; fields with no value are left out, and a title that ends up empty falls back to the default. */
export function eventTitle(a: EventTitleBooking): string {
  const who = a.contact_name ?? a.contact_email ?? a.contact_phone ?? null;
  const fallback = `${a.calendar_name}${who ? `: ${who}` : ""}`;
  const template = a.event_title?.trim();
  if (!template) return fallback.slice(0, 200);
  const values: Record<string, string | null | undefined> = {
    "contact.name": who,
    "contact.first_name": a.contact_first_name ?? (a.contact_name ? a.contact_name.split(" ")[0] : null),
    "contact.last_name": a.contact_last_name,
    "contact.email": a.contact_email,
    "contact.phone": a.contact_phone,
    "calendar.name": a.calendar_name,
  };
  const filled = template
    .replace(/\{\{\s*([a-z_.]+)\s*\}\}/gi, (_, key: string) => (values[key.toLowerCase()] ?? "").trim())
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    // Separators a missing field leaves behind: "Call - " → "Call".
    .replace(/(?:\s*[-–—:|,·/]\s*)+$/, "")
    .replace(/^(?:\s*[-–—:|,·/]\s*)+/, "")
    .trim();
  return (filled || fallback).slice(0, 200);
}
