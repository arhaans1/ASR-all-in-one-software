import type { StudioBlock, StudioContent } from "@asr/db";
import { z } from "zod";
import type { CamInputs } from "./cam";

/**
 * The CAM nurture sequences generator (docs/AI-GENERATORS.md "Nurture sequences"), from the
 * `cam-nurture-sequence-creator` skill. One model call per part, saved as one `nurture_sequence` document:
 * 15 recovery emails, 20 buyer emails, the assessment unlock sequence (4 emails + 1 WhatsApp), the call-booking
 * sequence (4 emails + 4 WhatsApp) and six weeks of WhatsApp group posts (4 a week) plus a pinned welcome.
 *
 * Links use our {{custom_values.*}} tags (the same syntax as the skill's GHL shortcodes). The call-booking messages
 * use our booking-message fields ({{first_name}}, {{date_time}}, {{meeting_link}}), so they paste straight into a
 * calendar's confirmation and reminders.
 */

const s = (max = 20000) => z.string().trim().max(max);
export const nurtureEmailSchema = z.object({ label: s(120), timing: s(200), subject: s(300), preheader: s(300).default(""), body: s(12000) });
export const nurtureWhatsappSchema = z.object({ label: s(120), timing: s(200), text: s(4000) });
const postSchema = z.object({
  kind: z.enum(["poll", "value", "call", "reflection", "extra"]),
  text: s(4000),
  poll: z.object({ question: s(300), options: z.array(s(100)).min(2).max(12) }).nullable().optional(),
});

/** Each part is one model call (buyer emails are two: Days 1 to 15, then Days 18 to 45). */
export const NURTURE_PARTS = ["recovery", "buyer_a", "buyer_b", "unlock", "call_booking", "community"] as const;
export type NurturePart = (typeof NURTURE_PARTS)[number];
export const NURTURE_PART_LABELS: Record<NurturePart, string> = {
  recovery: "Recovery emails",
  buyer_a: "Buyer emails 1 to 10",
  buyer_b: "Buyer emails 11 to 20",
  unlock: "Assessment unlock sequence",
  call_booking: "Call-booking sequence",
  community: "WhatsApp group posts",
};

export const nurturePartSchemas = {
  recovery: z.object({ emails: z.array(nurtureEmailSchema).min(10).max(20) }),
  buyer_a: z.object({ emails: z.array(nurtureEmailSchema).min(8).max(12) }),
  buyer_b: z.object({ emails: z.array(nurtureEmailSchema).min(8).max(12) }),
  unlock: z.object({ emails: z.array(nurtureEmailSchema).min(4).max(4), whatsapp: nurtureWhatsappSchema }),
  call_booking: z.object({ touchpoints: z.array(z.object({ label: s(120), timing: s(200), email: nurtureEmailSchema, whatsapp: s(4000) })).min(4).max(4) }),
  community: z.object({ welcome: s(4000), weeks: z.array(z.object({ week: z.number().int().min(1).max(12), theme: s(200), posts: z.array(postSchema).min(3).max(6) })).min(6).max(6) }),
} satisfies Record<NurturePart, z.ZodType>;

export const nurtureSchema = z.object({
  recovery: z.array(nurtureEmailSchema),
  buyer: z.array(nurtureEmailSchema),
  unlock: nurturePartSchemas.unlock,
  callBooking: nurturePartSchemas.call_booking.shape.touchpoints,
  community: nurturePartSchemas.community,
});
export type NurtureSequences = z.infer<typeof nurtureSchema>;

const EMAIL = `{"label": string, "timing": string, "subject": string, "preheader": string, "body": string}`;
export const NURTURE_SHAPES: Record<NurturePart, string> = {
  recovery: `{"emails": [15 x ${EMAIL}]}`,
  buyer_a: `{"emails": [10 x ${EMAIL}]}`,
  buyer_b: `{"emails": [10 x ${EMAIL}]}`,
  unlock: `{"emails": [4 x ${EMAIL}], "whatsapp": {"label": string, "timing": string, "text": string}}`,
  call_booking: `{"touchpoints": [4 x {"label": string, "timing": string, "email": ${EMAIL}, "whatsapp": string}]}`,
  community: `{"welcome": string, "weeks": [6 x {"week": number, "theme": string, "posts": [4 x {"kind": "poll"|"value"|"call"|"reflection", "text": string, "poll": {"question": string, "options": [string]} or null}]}]}`,
};

/** The link tags every part may use (our custom values; the agency sets them per account). */
export const NURTURE_LINK_TAGS = [
  { tag: "{{custom_values.landing_page}}", use: "the course offer / purchase page (recovery emails)" },
  { tag: "{{custom_values.community_link}}", use: "ONE link for course access and the community" },
  { tag: "{{custom_values.whatsapp_link}}", use: "the private WhatsApp group invitation" },
  { tag: "{{custom_values.weekly_call}}", use: "weekly call details / join link" },
  { tag: "{{custom_values.assessment_booking_link}}", use: "where an eligible buyer books the complimentary assessment call" },
] as const;

const COMMON = `Rules for every message:
- Write in the coach's voice, fourth-grade plain English, short lines, one clear CTA per message, no em dashes or en dashes (write "8 to 12").
- Never invent results, testimonials, credentials, scarcity, deadlines, income promises, URLs or merge fields. Use only the facts given.
- Individual emails start "Hi {{contact.first_name}}," and end with the coach's real name. Shared group posts never use a first-name tag.
- Use exactly these link tags (keep the braces and spelling), each only for its destination:
${NURTURE_LINK_TAGS.map((l) => `  ${l.tag}: ${l.use}`).join("\n")}
- No setup, workflow or automation notes inside the copy. The "timing" field holds the send timing label.`;

const ASSESSMENT = (i: CamInputs) =>
  `The complimentary 1:1 personalised assessment call with ${i.coachName || "the coach"} unlocks when the buyer finishes Module ${i.unlockModule}${i.modules[i.unlockModule - 1] ? ` ("${i.modules[i.unlockModule - 1]}")` : ""}. Usual value ₹15,000. They have 3 days from unlocking to book it free. Slots are limited because there are many students, so they go to serious students who want a proper personalised assessment and diagnosis (approved framing; add nothing to it).`;

/** The instruction for one part (the facts block and JSON shape are added by the runner). */
export function nurturePartPrompt(part: NurturePart, i: CamInputs): string {
  switch (part) {
    case "recovery":
      return `${COMMON}

Write the 15 RECOVERY emails for people who opted in but haven't bought, following the skill's sequence map (15 distinct jobs). Email 1 about two hours after the opt-in, then every three days: Day 0, 3, 6 ... 42. Email 1 is a helpful course-link follow-up (an opt-in alone doesn't mean checkout started or a payment failed). Emails 2 to 15 are value-led: distinct pains, costs, desired futures, belief shifts, real method teaching, proof (only the testimonials given), a small action, objections, course highlights, value, support and a warm final invitation. Every course-purchase CTA uses {{custom_values.landing_page}}. Don't repeat "complete your payment".`;
    case "buyer_a":
    case "buyer_b":
      return `${COMMON}

Write BUYER emails ${part === "buyer_a" ? "1 to 10 (Days 1, 2, 3, 4, 5, then 7, 9, 11, 13, 15)" : "11 to 20 (Days 18, 21, 24, 27, 30, 33, 36, 39, 42, 45)"} of the 20-email learning nurture, following the skill's sequence map. No payment or receipt email (the team sends it). Use the real module titles; share one useful idea per email, never a whole paid lesson. Course and community access use {{custom_values.community_link}}; weekly calls use {{custom_values.weekly_call}}.${part === "buyer_a" ? " Buyer Email 5 must explicitly invite them into the private WhatsApp group with {{custom_values.whatsapp_link}}." : ""} We don't know who watched what: use conditional wording ("If you've already watched ..., try ...; otherwise ..."). Never re-sell the course they bought.
${ASSESSMENT(i)} Explain this eligibility briefly and encourage unfinished learners to reach it; the main value stays learning and progress.`;
    case "unlock":
      return `${COMMON}

Write the ASSESSMENT UNLOCK SEQUENCE: U1 (email + WhatsApp) the moment the buyer finishes Module ${i.unlockModule}, then U2, U3 and U4 by email one day apart, all inside the 3-day window.
${ASSESSMENT(i)}
Each message stands alone (never "my last email"), its only action is booking with {{custom_values.assessment_booking_link}}, and the only other tag is {{contact.first_name}}. U2 to U4 are for people who haven't booked yet ("If you've already booked, you can ignore this" is fine). U4 says the free slot "closes soon". Lengths: U1 email 120 to 200 words, U2 and U3 80 to 160, U4 50 to 100, the WhatsApp message 40 to 80 words with *bold* only for the key line. No high-ticket mention, no pitch, no promise of "no selling".`;
    case "call_booking":
      return `${COMMON}

Write the CALL-BOOKING SEQUENCE for buyers who booked their complimentary assessment call with ${i.coachName || "the coach"}: C1 booking confirmation (straight after booking), C2 24 hours before, C3 1 hour before, C4 5 minutes before. Each touchpoint is one email and one WhatsApp message saying the same facts in different words.
In THESE messages only, use these booking fields instead of the link tags above: {{first_name}} for the greeting ("Hi {{first_name}},"), {{date_time}} for the date and time and {{meeting_link}} for the call link. C1 to C3 show {{date_time}} and {{meeting_link}}; C4 can show just {{meeting_link}}. No other fields.
It's the buyer's next milestone: a personal conversation about their situation and the sensible next step. Don't promise "no selling", don't mention any programme or price, no scarcity. Mention the ₹15,000 usual value at most once, in C1. Each message stands alone; only C2 says "tomorrow". Email lengths: C1 100 to 180 words, C2 80 to 150, C3 40 to 80, C4 20 to 50. WhatsApp: C1 40 to 80 words, others 15 to 50, *bold* only for the date and time.`;
    case "community":
      return `${COMMON}

Write the WHATSAPP GROUP posts: a pinned welcome, then six weeks of FOUR posts each (one native poll with its real question and 3 to 6 options, one practical value post, one weekly-call invitation using {{custom_values.weekly_call}}, one reflection / progress prompt), following the six-week topics in the skill's sequence map tailored to this course. It's a shared group of members at different stages: no first-name tags, no personal deadlines, no assessment or high-ticket pitch, no invented poll results. Posts are short (often 30 to 80 words), one question or action each, warm group address, restrained emoji. For non-poll posts set "poll" to null.`;
  }
}

const BOOKING_TAGS: [RegExp, string][] = [
  [/\{\{\s*appointment\.start_time\s*\}\}/g, "{{date_time}}"],
  [/\{\{\s*appointment\.meeting_location\s*\}\}/g, "{{meeting_link}}"],
  [/\{\{\s*contact\.first_name\s*\}\}/g, "{{first_name}}"],
];
/** Call-booking copy uses our booking-message fields even if the model wrote the GHL appointment tags. */
export function toBookingFields<T>(v: T): T {
  if (typeof v === "string") return BOOKING_TAGS.reduce((acc, [re, to]) => acc.replace(re, to), v as string) as T;
  if (Array.isArray(v)) return v.map(toBookingFields) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toBookingFields(x)])) as T;
  return v;
}

/** Puts the parts together (buyer emails in one list). */
export function assembleNurture(parts: Partial<Record<NurturePart, unknown>>): NurtureSequences {
  const p = parts as { [K in NurturePart]: z.infer<(typeof nurturePartSchemas)[K]> };
  return nurtureSchema.parse({
    recovery: p.recovery.emails,
    buyer: [...p.buyer_a.emails, ...p.buyer_b.emails],
    unlock: p.unlock,
    callBooking: toBookingFields(p.call_booking.touchpoints),
    community: p.community,
  });
}

const t = (text: string): StudioBlock => ({ type: "text", text });
const email = (e: z.infer<typeof nurtureEmailSchema>) => t(`${e.label} (${e.timing})\nSubject: ${e.subject}${e.preheader ? `\nPreview: ${e.preheader}` : ""}\n\n${e.body}`);

/** The readable document (data keeps the structure). */
export function nurtureToContent(n: NurtureSequences): StudioContent {
  const blocks: StudioBlock[] = [
    t(`Links used: ${NURTURE_LINK_TAGS.map((l) => l.tag).join(", ")}. Set them under Custom values before these go out.`),
    t(`RECOVERY EMAILS (${n.recovery.length})`),
    ...n.recovery.map(email),
    t(`BUYER EMAILS (${n.buyer.length})`),
    ...n.buyer.map(email),
    t("ASSESSMENT UNLOCK SEQUENCE"),
    ...n.unlock.emails.map(email),
    t(`${n.unlock.whatsapp.label} (${n.unlock.whatsapp.timing}), WhatsApp\n\n${n.unlock.whatsapp.text}`),
    t("CALL-BOOKING SEQUENCE (paste into the assessment calendar's booking messages)"),
    ...n.callBooking.flatMap((c) => [email({ ...c.email, label: `${c.label}: email`, timing: c.timing }), t(`${c.label}: WhatsApp (${c.timing})\n\n${c.whatsapp}`)]),
    t("WHATSAPP GROUP POSTS"),
    t(`Pinned welcome\n\n${n.community.welcome}`),
    ...n.community.weeks.map((w) =>
      t(
        [
          `Week ${w.week}: ${w.theme}`,
          ...w.posts.map((p) => `\n[${p.kind}] ${p.text}${p.poll ? `\nPoll: ${p.poll.question}\n${p.poll.options.map((o) => `○ ${o}`).join("\n")}` : ""}`),
        ].join("\n"),
      ),
    ),
  ];
  return { blocks: blocks.slice(0, 500) };
}

/** Which parts a revision touches (the model picks; an empty answer means all of them). */
export const revisePartsSchema = z.object({ parts: z.array(z.enum(NURTURE_PARTS)).default([]) });
