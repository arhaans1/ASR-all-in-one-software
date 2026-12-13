import type { BookingQuestion } from "@asr/db";
import { labelName } from "./input-names";

/** Browser-safe: what a booking link fills in on the booking form (docs/CALENDARS.md "Fill in the visitor's details"). */

/** The input name for a booking question: its label in snake_case ("What's your budget?" → whats_your_budget). */
export const questionInputName = (q: Pick<BookingQuestion, "id" | "label">) => labelName(q.label).slice(0, 60) || q.id;

/** What a booking link can fill in for the visitor (docs/CALENDARS.md "Fill in the visitor's details"). */
export type BookingPrefill = { name: string; email: string; phone: string; answers: Record<string, string> };

/**
 * The visitor's details from the booking link's query: `name` (or `full_name`, or `first_name` + `last_name`),
 * `email`, `phone`, and booking questions by their id or input name (questionInputName). Only fills the form: what is
 * booked is still what the visitor sends. Values that aren't plausible (a bad email, letters in a phone number, a
 * choice that isn't one of the options, a merge tag left unfilled like `{{contact.email}}`) are left out.
 */
export function bookingPrefill(search: string, questions: Pick<BookingQuestion, "id" | "label" | "kind" | "options">[] = []): BookingPrefill {
  const q = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const get = (key: string, max: number) => {
    const v = (q.get(key) ?? "").replace(/\s+/g, " ").trim();
    return v.includes("{{") || v.includes("}}") ? "" : v.slice(0, max);
  };
  const name = get("name", 120) || get("full_name", 120) || [get("first_name", 60), get("last_name", 60)].filter(Boolean).join(" ");
  const email = get("email", 254).toLowerCase();
  // An unencoded "+" (e.g. from {{contact.phone}} in a link) arrives as a space: put it back.
  const phone = /^ \d/.test(q.get("phone") ?? "") ? `+${get("phone", 39)}` : get("phone", 40);
  const answers: Record<string, string> = {};
  for (const question of questions.slice(0, 20)) {
    const raw = get(question.id, 4000) || get(questionInputName(question), 4000);
    if (!raw) continue;
    if (question.kind === "choice") {
      const match = (question.options ?? []).find((o) => o.toLowerCase() === raw.toLowerCase());
      if (match) answers[question.id] = match;
    } else {
      answers[question.id] = raw.slice(0, question.kind === "long" ? 2000 : 500);
    }
  }
  return {
    name,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "",
    phone: /^\+?[\d\s().-]{7,40}$/.test(phone) ? phone : "",
    answers,
  };
}

/** A booking link with the contact's details filled in (empty details are left out). */
export function bookingLinkFor(url: string, contact: { name?: string | null; email?: string | null; phone?: string | null }): string {
  const params = new URLSearchParams();
  if (contact.name?.trim()) params.set("name", contact.name.trim());
  if (contact.email?.trim()) params.set("email", contact.email.trim());
  if (contact.phone?.trim()) params.set("phone", contact.phone.trim());
  const qs = params.toString();
  return qs ? `${url}${url.includes("?") ? "&" : "?"}${qs}` : url;
}
