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
  /** {{appointment.*}} in automations: the contact's next booked appointment (start_time, meeting_location, …). */
  appointment?: Record<string, string | undefined>;
  /** {{form.name}} and {{form.answers}} in a form's confirmation email. */
  form?: Record<string, string | undefined>;
  /** Defaults to the current time. */
  now?: Date;
};

const TAG = /\{\{\s*([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\s*(?:\|\s*("[^"]*"|[^}]*?))?\s*\}\}/gi;

function rightNow(now: Date): Record<string, string> {
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`,
    year: String(now.getFullYear()),
    month_name: now.toLocaleString("en-IN", { month: "long" }),
    day_of_week: now.toLocaleString("en-IN", { weekday: "long" }),
    time: now.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }),
  };
}

function lookup(ctx: MergeContext, path: string): string | undefined {
  const [group, ...rest] = path.toLowerCase().split(".");
  const key = rest.join(".");
  if (group === "right_now") return rightNow(ctx.now ?? new Date())[key];
  const source = (ctx as Record<string, unknown>)[group as string] as Record<string, string | undefined> | undefined;
  return source?.[key];
}

export function renderTemplate(template: string, ctx: MergeContext): string {
  return template.replace(TAG, (_match, path: string, fallback?: string) => {
    const value = lookup(ctx, path);
    if (value !== undefined && value !== null && String(value).trim() !== "") return String(value);
    if (fallback === undefined) return "";
    const f = fallback.trim();
    return f.startsWith('"') && f.endsWith('"') ? f.slice(1, -1) : f;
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
  { group: "Account", label: "Agency name", tag: "agency.name" },
  { group: "Date", label: "Today", tag: "right_now.date" },
  { group: "Date", label: "Year", tag: "right_now.year" },
];
