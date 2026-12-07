/**
 * "Write with AI" in the email designer (GHL's Content AI for emails), with the client's own AI key (billed to their
 * Claude, ChatGPT, Grok or OpenRouter account): a subject, preview text, heading, paragraphs and a button for the person
 * to edit; nothing is saved or sent (docs/EMAIL-TEMPLATES.md "Write with AI"). Inbox replies and social posts are in
 * ./ai-writing.ts.
 */
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import type { EmailDraft } from "./email-design";
import { isPermissionDenied, UserFacingError } from "./errors";
import { prepareAiRequest, recordAiUsage, type BrandContext } from "./page-ai";

export type EmailAiDeps = { ai?: (credential: AiCredential) => AiClient };
type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string };

async function prepare(tx: UserTx, scope: Scope) {
  try {
    return await prepareAiRequest(tx, scope);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("AI writing uses the account's AI key, which needs access to Funnels & Websites. Ask an admin.");
    throw error;
  }
}

function factsBlock(brand: BrandContext) {
  return brand.facts.length ? brand.facts.map((f) => `- ${f.name}: ${f.value}`).join("\n") : "";
}

export const emailWriteInput = z.object({
  /** What the email is about, e.g. "Invite past students to the March batch, 20% off until Friday". */
  instruction: z.string().trim().max(1000, "Keep the description under 1,000 characters").default(""),
  /** The email's current subject and words, to rewrite or improve. */
  subject: z.string().max(300).default(""),
  current: z.string().max(8000).default(""),
});

/** The instructions for an email (exported for tests). */
export function emailPrompt(brand: BrandContext, input: z.infer<typeof emailWriteInput>) {
  const system = `You write marketing and follow-up emails for ${brand.businessName}, a small business (often in India), sent to its contacts.

Known facts about the business (the only facts you may use):
${factsBlock(brand) || "(none given)"}

How to write:
- subject: under 60 characters, specific and curiosity-raising, no clickbait, no ALL CAPS, at most one emoji.
- preheader: one line under 100 characters that adds to the subject (shown next to it in the inbox).
- heading: a short headline for the top of the email.
- paragraphs: 2 to 5 short paragraphs (one to three sentences each). Start with a greeting using {{contact.first_name | there}}, e.g. "Hi {{contact.first_name | there}},". Plain, warm and personal, like a person writing, not an advert. **bold** for one or two key phrases is fine; no headings, lists or other markdown. End with a sign-off line like "Warm regards," followed by "${brand.businessName.replace(/"/g, "")}" on its own line in the same paragraph.
- buttonLabel: the one call to action, 2 to 4 words (e.g. "Book my seat"); empty if the email needs none.
- buttonUrl: only a full https:// link given in the request; otherwise empty.
- Never invent prices, dates, offers, discounts, statistics, testimonials, addresses, phone numbers or links. Where one is needed but not given, write a placeholder in square brackets, e.g. "[add the date]".
- Write in the language the request is written in. Use ₹ for prices unless told otherwise.`;
  const current = input.current.trim();
  const prompt = current
    ? `Current email${input.subject.trim() ? ` (subject: ${input.subject.trim()})` : ""}:\n${current}\n\n${input.instruction ? `Rewrite it like this: ${input.instruction}` : "Improve it: a sharper subject, a clearer opening, shorter paragraphs and one call to action. Keep its meaning and facts."}`
    : `Write an email about: ${input.instruction}`;
  return { system, prompt };
}

const emailSchema = z.object({
  subject: z.string().max(300),
  preheader: z.string().max(300),
  heading: z.string().max(300),
  paragraphs: z.array(z.string().max(2000)).max(10),
  buttonLabel: z.string().max(200),
  buttonUrl: z.string().max(2000),
});

/** "Write with AI" in the email designer: subject, preview text, heading, paragraphs and a button, for the person to edit. */
export async function writeEmail(run: Runner, scope: Scope, raw: z.input<typeof emailWriteInput>, deps: EmailAiDeps = {}): Promise<EmailDraft> {
  const input = emailWriteInput.parse(raw);
  if (!input.instruction && !input.current.trim()) throw new UserFacingError("Say what the email is about, or write some of it for the AI to improve.");
  const { credential, brand } = await run((tx) => prepare(tx, scope));
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = emailPrompt(brand, input);
  const out = await ai.generate({ system, prompt, schema: emailSchema, name: "email" });
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "email_writer", inputTokens: out.inputTokens, outputTokens: out.outputTokens }));
  const d = out.data;
  const paragraphs = d.paragraphs.map((p) => p.trim()).filter(Boolean).slice(0, 8);
  if (!paragraphs.length) throw new UserFacingError("The AI didn't write anything. Try again with a little more detail.");
  // A link only when it's a real https address (one the person gave); otherwise the designer's "add a link" placeholder.
  const url = /^https:\/\/[^\s/]+\.[^\s]+$/i.test(d.buttonUrl.trim()) ? d.buttonUrl.trim() : "";
  return { subject: d.subject.trim().slice(0, 150), preheader: d.preheader.trim().slice(0, 200), heading: d.heading.trim().slice(0, 300), paragraphs: paragraphs.map((p) => p.slice(0, 5000)), buttonLabel: d.buttonLabel.trim().slice(0, 80), buttonUrl: url };
}
