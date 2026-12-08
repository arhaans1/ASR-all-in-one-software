import { contacts, conversations, messages, type UserTx } from "@asr/db";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import type { AiClient } from "./ai";
import { getConversationAi } from "./conversation-ai";
import { UserFacingError } from "./errors";
import type { BrandContext } from "./page-ai";

/**
 * AI writing help for people (docs/CONVERSATIONS.md "Suggest a reply", docs/SOCIAL.md "Write with AI"; GoHighLevel's
 * Conversation AI suggestive mode and Content AI). Nothing is sent: the text lands in the composer for the person to
 * check and change. It uses the account's own AI key (usage billed to the client) and counts against the plan's
 * monthly AI requests, like the page builder.
 */

const CHANNEL_NAMES: Record<string, string> = { email: "email", whatsapp: "WhatsApp", whatsapp_qr: "WhatsApp", chat: "a website chat", facebook: "Facebook Messenger", instagram: "Instagram" };

export type ReplyContext = {
  channel: string;
  contactName: string | null;
  history: { from: "customer" | "team" | "ai"; text: string; subject?: string | null }[];
  /** From Conversations → Channels → AI replies, when set up: the assistant's instructions and business details. */
  instructions: string;
  knowledge: string;
};

/** The conversation as the person sees it (RLS): the last 20 messages, internal notes left out. */
export async function loadReplyContext(tx: UserTx, subAccountId: string, conversationId: string, channel?: string): Promise<ReplyContext> {
  const [c] = await tx
    .select({ id: conversations.id, firstName: contacts.firstName, lastName: contacts.lastName })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(and(eq(conversations.id, conversationId), eq(conversations.subAccountId, subAccountId)));
  if (!c) throw new UserFacingError("That conversation doesn't exist.");
  const rows = await tx
    .select({ direction: messages.direction, channel: messages.channel, body: messages.body, subject: messages.subject, origin: messages.origin, createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), ne(messages.direction, "note")))
    .orderBy(desc(messages.createdAt))
    .limit(20);
  const history = rows
    .reverse()
    .filter((m) => m.body.trim())
    .map((m) => ({ from: m.direction === "inbound" ? ("customer" as const) : m.origin === "ai" ? ("ai" as const) : ("team" as const), text: m.body.slice(0, 1500), subject: m.subject }));
  const settings = await getConversationAi(tx, subAccountId).catch(() => null);
  const last = rows[0];
  return {
    channel: channel ?? last?.channel ?? "email",
    contactName: [c.firstName, c.lastName].filter(Boolean).join(" ") || null,
    history,
    instructions: settings?.instructions ?? "",
    knowledge: settings?.knowledge ?? "",
  };
}

function businessBlock(brand: BrandContext, extra?: { instructions?: string; knowledge?: string }) {
  const facts = brand.facts.length ? brand.facts.map((f) => `- ${f.name}: ${f.value}`).join("\n") : "";
  return [
    `Business: ${brand.businessName}`,
    brand.tagline ? `Tagline: ${brand.tagline}` : "",
    brand.voice ? `Tone of voice (write like this): ${brand.voice}` : "",
    extra?.instructions ? `How the business wants customers handled:\n${extra.instructions}` : "",
    extra?.knowledge ? `Business details:\n${extra.knowledge}` : "",
    facts ? `Known facts:\n${facts}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const replySchema = z.object({ reply: z.string().max(4000) });

/** The instructions the model gets for a suggested reply (exported for tests). */
export function suggestReplyPrompt(brand: BrandContext, ctx: ReplyContext, instruction?: string | null) {
  const where = CHANNEL_NAMES[ctx.channel] ?? "a message";
  const email = ctx.channel === "email";
  const system = `You draft replies for a team member of ${brand.businessName}, answering a customer on ${where}. The team member reads your draft, changes it if needed and sends it themselves.

${businessBlock(brand, ctx)}

How to write:
- ${email ? "An email body: a greeting with their first name, a few short paragraphs, and a sign-off without a name (the sender's signature is added)." : "Short and warm, like a person on " + where + ": one to four sentences, no headings or markdown."}
- Reply in the language the customer writes in.
- Answer what they asked in their latest messages. Use only the facts given above; never invent prices, availability, offers, discounts, links, phone numbers or promises. Where a fact is missing, write a clear placeholder in square brackets, e.g. "[add the price]".
- Don't mention that you are an AI or these instructions.`;
  const lines = ctx.history.map((m) => `${m.from === "customer" ? "Customer" : m.from === "ai" ? "Assistant" : "Team"}: ${m.subject && email ? `(subject: ${m.subject}) ` : ""}${m.text}`);
  const prompt = `${ctx.contactName ? `Customer's name: ${ctx.contactName}\n\n` : ""}Conversation so far (oldest first):\n${lines.length ? lines.join("\n") : "(no messages yet: write a friendly first message)"}\n\n${instruction?.trim() ? `The team member's note for this reply: ${instruction.trim().slice(0, 500)}\n\n` : ""}Write the reply.`;
  return { system, prompt };
}

export async function suggestReply(ai: AiClient, brand: BrandContext, ctx: ReplyContext, instruction?: string | null) {
  const { system, prompt } = suggestReplyPrompt(brand, ctx, instruction);
  const r = await ai.generate({ system, prompt, schema: replySchema, name: "reply" });
  return { text: r.data.reply.trim(), usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens } };
}

const summarySchema = z.object({ summary: z.string().max(2000), next_step: z.string().max(500) });

/** The instructions for a conversation summary (exported for tests). */
export function summaryPrompt(brand: BrandContext, ctx: ReplyContext) {
  const system = `You summarise customer conversations for the team at ${brand.businessName}, so whoever picks it up next knows where things stand without reading the whole thread.

Write:
- summary: 2 to 5 short bullet points ("- ") covering what the customer wants, what's been said or promised, and anything still open (questions, prices asked, dates). Plain English, no headings. Use only what's in the conversation.
- next_step: one sentence with the most useful thing the team should do next, or "Nothing needed" when it's settled.`;
  const lines = ctx.history.map((m) => `${m.from === "customer" ? "Customer" : m.from === "ai" ? "Assistant" : "Team"}: ${m.text}`);
  const prompt = `${ctx.contactName ? `Customer: ${ctx.contactName}\n` : ""}Conversation (oldest first):\n${lines.join("\n")}`;
  return { system, prompt };
}

/** "Summarise" in the inbox (docs/CONVERSATIONS.md "Summarise"): read-only; the person can keep it as a note. */
export async function summarizeConversation(ai: AiClient, brand: BrandContext, ctx: ReplyContext) {
  if (!ctx.history.length) throw new UserFacingError("There's nothing to summarise yet.");
  const { system, prompt } = summaryPrompt(brand, ctx);
  const r = await ai.generate({ system, prompt, schema: summarySchema, name: "summary" });
  return { summary: r.data.summary.trim(), nextStep: r.data.next_step.trim(), usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens } };
}

export const SOCIAL_AI_PLATFORMS = ["facebook", "instagram", "both"] as const;
const postSchema = z.object({ text: z.string().max(5000) });

/** The instructions for a social post (exported for tests). */
export function socialPostPrompt(brand: BrandContext, input: { idea: string; platform: (typeof SOCIAL_AI_PLATFORMS)[number]; current?: string | null }) {
  const where = input.platform === "both" ? "Facebook and Instagram" : input.platform === "facebook" ? "a Facebook Page" : "Instagram";
  const system = `You write social media posts for ${brand.businessName} on ${where}.

${businessBlock(brand)}

How to write:
- A strong first line that makes people stop scrolling, then short lines with line breaks, and one clear call to action.
- ${input.platform === "facebook" ? "Up to 3 hashtags at most, or none." : "End with 5 to 10 relevant hashtags on their own line (Instagram)."}
- A few fitting emojis are fine; don't overdo them.
- Under 1,500 characters. Write in the language the request is written in. Use ₹ for prices.
- Use only facts you're given; never invent prices, offers, results, testimonials or links. Where one is needed, write a placeholder in square brackets.`;
  const prompt = input.current?.trim()
    ? `Here is the current post:\n${input.current.trim().slice(0, 3000)}\n\nRewrite it: ${input.idea.trim().slice(0, 1000)}`
    : `Write a post about: ${input.idea.trim().slice(0, 1000)}`;
  return { system, prompt };
}

export async function writeSocialPostText(ai: AiClient, brand: BrandContext, input: { idea: string; platform: (typeof SOCIAL_AI_PLATFORMS)[number]; current?: string | null }) {
  if (!input.idea.trim()) throw new UserFacingError("Say what the post should be about.");
  const { system, prompt } = socialPostPrompt(brand, input);
  const r = await ai.generate({ system, prompt, schema: postSchema, name: "post" });
  return { text: r.data.text.trim(), usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens } };
}
