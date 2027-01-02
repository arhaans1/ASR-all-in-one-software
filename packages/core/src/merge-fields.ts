/**
 * Merge tags ({{contact.first_name}}, {{custom_values.support_email}}, …) used in messages,
 * emails and pages. Browser-safe: no server imports.
 *
 * Syntax: {{ path }} or {{ path | fallback }} — the fallback is used when the value is empty,
 * e.g. "Hi {{contact.first_name | there}}". Unknown tags render as empty text.
 */

export type MergeContext = {
  contact?: Record<string, string | undefined>;
  custom_values?: Record<string, string | undefined>;
  location?: Record<string, string | undefined>;
  agency?: Record<string, string | undefined>;
  user?: Record<string, string | undefined>;
  /** {{funnel.*}}: the funnel's settings (see funnel-settings). */
  funnel?: Record<string, string | undefined>;
  /** {{appointment.*}} in automations: the booking the run is about, else the contact's next booked one (start_time, meeting_location, …). */
  appointment?: Record<string, string | undefined>;
  /** {{form.name}} and {{form.answers}} in a form's confirmation email; in automations also {{form.ai_result}} and {{form.ai_reasons}}. */
  form?: Record<string, string | undefined>;
  /** {{recipient.first_name}} in "Notify team": the team member the message goes to. */
  recipient?: Record<string, string | undefined>;
  /** {{lead.details}} and {{lead.link}} in "Notify team": the contact's details, and a link to them in the CRM. */
  lead?: Record<string, string | undefined>;
  /** {{webhook.<field>}} in automations started by an inbound webhook: the request's fields. */
  webhook?: Record<string, string | undefined>;
  /** {{webhook_response.<path>}} in automations: the last "Custom webhook" response of the run (flattened JSON, http_status). */
  webhook_response?: Record<string, string | undefined>;
  /** Defaults to the current time. */
  now?: Date;
  /** The client account's time zone for {{right_now.*}} (the server runs in UTC). Defaults to India's. */
  timeZone?: string | null;
};

const TAG = /\{\{\s*([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\s*(?:\|\s*("[^"]*"|[^}]*?))?\s*\}\}/gi;

/** Today's date and the time in the account's time zone (not the server's, which is UTC). */
function rightNow(now: Date, timeZone: string | null | undefined): Record<string, string> {
  let tz = timeZone || "Asia/Kolkata";
  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: tz });
  } catch {
    tz = "Asia/Kolkata";
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.day}/${parts.month}/${parts.year}`,
    year: String(parts.year),
    month_name: now.toLocaleString("en-IN", { month: "long", timeZone: tz }),
    day_of_week: now.toLocaleString("en-IN", { weekday: "long", timeZone: tz }),
    time: now.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: tz }),
  };
}

function lookup(ctx: MergeContext, path: string): string | undefined {
  const [group, ...rest] = path.toLowerCase().split(".");
  const key = rest.join(".");
  if (group === "right_now") return rightNow(ctx.now ?? new Date(), ctx.timeZone)[key];
  const source = (ctx as Record<string, unknown>)[group as string] as Record<string, string | undefined> | undefined;
  return source?.[key];
}

/**
 * Fills the tags in. `escape` (optional) is applied to each filled-in value and fallback, e.g. to put them inside a
 * JSON string or a URL; the template's own text is left as written.
 */
export function renderTemplate(template: string, ctx: MergeContext, escape: (value: string) => string = (v) => v): string {
  return template.replace(TAG, (_match, path: string, fallback?: string) => {
    const value = lookup(ctx, path);
    if (value !== undefined && value !== null && String(value).trim() !== "") return escape(String(value));
    if (fallback === undefined) return "";
    const f = fallback.trim();
    return escape(f.startsWith('"') && f.endsWith('"') ? f.slice(1, -1) : f);
  });
}

/** Tags used in a template that the context can't fill (for warnings in editors). */
export function unknownTags(template: string, known: Set<string>): string[] {
  const out = new Set<string>();
  for (const m of template.matchAll(TAG)) {
    const path = m[1]!.toLowerCase();
    if (!path.startsWith("right_now.") && !known.has(path)) out.add(path);
  }
  return [...out];
}

export type MergeTag = { group: string; label: string; tag: string };

export const STANDARD_CONTACT_TAGS: MergeTag[] = [
  { group: "Contact", label: "First name", tag: "contact.first_name" },
  { group: "Contact", label: "Last name", tag: "contact.last_name" },
  { group: "Contact", label: "Full name", tag: "contact.name" },
  { group: "Contact", label: "Email", tag: "contact.email" },
  { group: "Contact", label: "Phone", tag: "contact.phone" },
  { group: "Contact", label: "Company", tag: "contact.company_name" },
  { group: "Account", label: "Business name", tag: "location.name" },
  { group: "Account", label: "Business phone", tag: "location.phone" },
  { group: "Account", label: "Business address", tag: "location.address" },
  { group: "Account", label: "Agency name", tag: "agency.name" },
  { group: "Date", label: "Today", tag: "right_now.date" },
  { group: "Date", label: "Year", tag: "right_now.year" },
];
