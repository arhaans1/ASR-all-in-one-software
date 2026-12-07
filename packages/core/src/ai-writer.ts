/**
 * Writing help with the client's own AI key (GHL's "Content AI"), billed to their Claude, ChatGPT, Grok or OpenRouter
 * account: "Suggest a reply" in the inbox drafts the next message from the conversation and the business details, and
 * "Write with AI" in the social planner drafts a post. Nothing is sent: the text goes into the box for the person to
 * edit (docs/CONVERSATIONS.md "Suggest a reply", docs/SOCIAL.md "Write with AI").
 */
import { contacts, conversationAi, conversations, messages, type UserTx } from "@asr/db";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import { prepareAiRequest, recordAiUsage, type BrandContext } from "./page-ai";

/** Messages of the conversation the model reads (newest, oldest first in the prompt). */
export const SUGGEST_HISTORY = 20;
const MAX_MESSAGE = 1500;

export type WriterDeps = { ai?: (credential: AiCredential) => AiClient };
type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string };

const CHANNEL_LABEL: Record<string, string> = { email: "email", whatsapp: "WhatsApp", whatsapp_qr: "WhatsApp", chat: "the website chat", facebook: "Facebook Messenger", instagram: "Instagram" };

const hintInput = z.string().trim().max(500, "Keep the note under 500 characters");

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

type ReplyContext = {
  business: string;
  channel: string;
  contactName: string | null;
  knowledge: string;
  instructions: string;
  facts: string;
  history: { who: "customer" | "team" | "note"; body: string; subject: string | null }[];
};

/** The instructions for a suggested reply (exported for tests). */
export function suggestReplyPrompt(c: ReplyContext, hint: string) {
  const where = CHANNEL_LABEL[c.channel] ?? "a message";
  const email = c.channel === "email";
  const system = `You draft the next reply for a team member of ${c.business}. They will read and edit it before sending it on ${where}.

Instructions from the business:
${c.instructions || "(none)"}

Business details (the only facts you may use):
${[c.knowledge, c.facts].filter(Boolean).join("\n\n") || "(none given)"}

How to write:
- ${email ? "A short, friendly email body: a greeting with the customer's first name if known, the answer, and a simple sign-off without a name or signature (the app adds the signature)." : "Like a helpful person on " + where + ": short (one to four sentences), warm and plain. No headings or markdown."}
- Reply in the language the customer writes in. Answer what they asked last; move things forward (a next step, a question, a booking) without being pushy.
- Use only the business details above. Never invent prices, availability, offers, discounts, addresses, links, phone numbers or promises. Where a fact is needed but missing, write a clear placeholder in square brackets, e.g. "[add the price]".
- Team notes are private context for you: never quote or mention them.
- Return only the message text in "reply": no subject line, no quotes around it, no explanation.`;
  const lines = c.history.map((m) => `${m.who === "customer" ? "Customer" : m.who === "team" ? "Team" : "Team note (private)"}: ${m.subject ? `[${m.subject}] ` : ""}${m.body}`);
  const prompt = `${c.contactName ? `Customer's name: ${c.contactName}\n\n` : ""}Conversation so far (oldest first):\n${lines.join("\n") || "(no messages yet: write a friendly first message)"}\n\n${hint ? `What the team member wants the reply to say or do: ${hint}\n\n` : ""}Write the reply.`;
  return { system, prompt };
}

/** Reads the conversation (as the person, RLS) for a suggestion. */
async function replyContext(tx: UserTx, subAccountId: string, conversationId: string, brand: BrandContext): Promise<ReplyContext> {
  const [conv] = await tx
    .select({ id: conversations.id, firstName: contacts.firstName, lastName: contacts.lastName })
    .from(conversations)
    .leftJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(and(eq(conversations.subAccountId, subAccountId), eq(conversations.id, conversationId)));
  if (!conv) throw new UserFacingError("Conversation not found.");
  const rows = await tx
    .select({ direction: messages.direction, channel: messages.channel, subject: messages.subject, body: messages.body })
    .from(messages)
    .where(and(eq(messages.subAccountId, subAccountId), eq(messages.conversationId, conversationId)))
    .orderBy(desc(messages.createdAt))
    .limit(SUGGEST_HISTORY);
  rows.reverse();
  const [ai] = await tx.select({ knowledge: conversationAi.knowledge, instructions: conversationAi.instructions }).from(conversationAi).where(eq(conversationAi.subAccountId, subAccountId));
  const lastReal = [...rows].reverse().find((m) => m.channel !== "note");
  const name = [conv.firstName, conv.lastName].filter(Boolean).join(" ").trim();
  return {
    business: brand.businessName,
    channel: lastReal?.channel ?? "email",
    contactName: name || null,
    knowledge: ai?.knowledge ?? "",
    instructions: ai?.instructions ?? "",
    facts: factsBlock(brand),
    history: rows
      .filter((m) => m.body.trim())
      .map((m) => ({ who: m.channel === "note" ? "note" : m.direction === "inbound" ? "customer" : "team", body: m.body.trim().slice(0, MAX_MESSAGE), subject: m.channel === "email" ? m.subject : null })),
  };
}

const replySchema = z.object({ reply: z.string().max(4000) });

/**
 * "Suggest a reply": checks the plan's AI limit and loads the client's key, reads the conversation (both as the person),
 * calls their AI outside any transaction, then records the usage. Returns the draft text.
 */
export async function suggestReply(run: Runner, scope: Scope, conversationId: string, hint: string, deps: WriterDeps = {}) {
  const note = hintInput.parse(hint ?? "");
  const { credential, ctx } = await run(async (tx) => {
    const { credential, brand } = await prepare(tx, scope);
    return { credential, ctx: await replyContext(tx, scope.subAccountId, conversationId, brand) };
  });
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = suggestReplyPrompt(ctx, note);
  const out = await ai.generate({ system, prompt, schema: replySchema, name: "reply" });
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "reply_suggestion", inputTokens: out.inputTokens, outputTokens: out.outputTokens }));
  const text = out.data.reply.trim();
  if (!text) throw new UserFacingError("The AI didn't suggest anything. Try again, or add a note on what to say.");
  return { text };
}

export const socialWriteInput = z.object({
  /** What the post is about, e.g. "Diwali offer: 20% off teeth whitening until 5 Nov". */
  instruction: z.string().trim().max(1000, "Keep the description under 1,000 characters").default(""),
  /** The current text, to rewrite or improve. */
  draft: z.string().max(5000).default(""),
  platforms: z.array(z.enum(["facebook", "instagram"])).max(2).default([]),
});

/** The instructions for a social post (exported for tests). */
export function socialPostPrompt(brand: BrandContext, input: z.infer<typeof socialWriteInput>) {
  const where = input.platforms.length ? input.platforms.map((p) => (p === "instagram" ? "Instagram" : "Facebook")).join(" and ") : "Facebook and Instagram";
  const system = `You write social media posts for ${brand.businessName}, a small business (often in India), to post on ${where}.

Known facts about the business (the only facts you may use):
${factsBlock(brand) || "(none given)"}

How to write:
- Open with a hook in the first line; then the point in short lines; end with one clear call to action.
- Plain, specific and warm. No hype words like "revolutionary" or "unleash". A few fitting emojis are fine.
- ${input.platforms.includes("instagram") ? "Instagram: under 2,200 characters, and 3 to 8 relevant hashtags at the end (never more than 30)." : "Up to 3 relevant hashtags at the end."}
- Never invent prices, dates, offers, statistics, testimonials, addresses, phone numbers or links. Where one is needed but not given, write a placeholder in square brackets, e.g. "[add the date]".
- Write in the language the request is written in. Use ₹ for prices unless told otherwise.
- Return only the post text in "text".`;
  const prompt = input.draft.trim()
    ? `Current post:\n${input.draft.trim()}\n\n${input.instruction ? `Change it like this: ${input.instruction}` : "Improve it: clearer hook, tighter lines, one call to action. Keep its meaning and facts."}`
    : `Write a post about: ${input.instruction}`;
  return { system, prompt };
}

const postSchema = z.object({ text: z.string().max(5000) });

/** "Write with AI" in the social planner: a new post from a description, or the current text rewritten. */
export async function writeSocialPost(run: Runner, scope: Scope, raw: z.input<typeof socialWriteInput>, deps: WriterDeps = {}) {
  const input = socialWriteInput.parse(raw);
  if (!input.instruction && !input.draft.trim()) throw new UserFacingError("Say what the post is about, or write a draft for the AI to improve.");
  const { credential, brand } = await run((tx) => prepare(tx, scope));
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = socialPostPrompt(brand, input);
  const out = await ai.generate({ system, prompt, schema: postSchema, name: "post" });
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "social_post", inputTokens: out.inputTokens, outputTokens: out.outputTokens }));
  const text = out.data.text.trim().slice(0, input.platforms.includes("instagram") ? 2200 : 5000);
  if (!text) throw new UserFacingError("The AI didn't write anything. Try again with a little more detail.");
  return { text };
}
