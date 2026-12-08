/** Lead scoring rule events (docs/CONTACTS.md "Scoring rules"); no server imports, so the rules page can use them. */
/** What a rule can choose to narrow the event to (one item; none = any). */
export type ScoreRef = "form" | "calendar" | "product" | "tag" | "page" | "link" | "webinar" | "course" | null;

export const SCORE_EVENTS = {
  form_submitted: { label: "Submits a form", ref: "form" },
  appointment_booked: { label: "Books an appointment", ref: "calendar" },
  order_paid: { label: "Pays", ref: "product" },
  email_opened: { label: "Opens an email", ref: null },
  email_clicked: { label: "Clicks a link in an email", ref: null },
  customer_replied: { label: "Replies (email or WhatsApp)", ref: null },
  tag_added: { label: "Gets a tag", ref: "tag" },
  page_visited: { label: "Visits a page", ref: "page" },
  trigger_link_clicked: { label: "Clicks a trigger link", ref: "link" },
  webinar_attended: { label: "Attends a webinar", ref: "webinar" },
  course_completed: { label: "Completes a course", ref: "course" },
  appointment_no_show: { label: "Misses an appointment (no-show)", ref: "calendar" },
  email_unsubscribed: { label: "Unsubscribes from email", ref: null },
  email_bounced: { label: "Has an email bounce", ref: null },
} as const satisfies Record<string, { label: string; ref: ScoreRef }>;
export type ScoreEvent = keyof typeof SCORE_EVENTS;

export type ScoreRule = { id: string; name: string; status: string; event: ScoreEvent; ref: string; points: number };
