/**
 * "Write with AI" on a proposal or contract (GHL's Content AI in Documents & Contracts): the account's own AI key
 * (billed to the client) drafts the proposal or agreement text from a short description, the client, the document's
 * lines and the business details, or improves the text already there. Nothing is saved: the text goes into the box for
 * the person to read, edit and save. Docs: docs/DOCUMENTS.md "Write with AI".
 */
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import { DOCUMENT_BLOCK_GUIDE } from "./document-blocks";
import { getDocument } from "./documents";
import { isPermissionDenied, UserFacingError } from "./errors";
import { prepareAiRequest, recordAiUsage, type BrandContext } from "./page-ai";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string };
export type DocumentAiDeps = { ai?: (credential: AiCredential) => AiClient };

/** The longest text the AI may return (the box holds 50,000 characters). */
export const DOCUMENT_AI_MAX = 20000;

export const documentAiInput = z.object({
  /** What to write, e.g. "3-month Meta ads retainer, monthly report, 30 days' notice". */
  instruction: z.string().trim().max(2000, "Keep the description under 2,000 characters").default(""),
  /** The text in the box now, to improve or change. */
  draft: z.string().max(50000).default(""),
});

export type DocumentAiContext = {
  kind: "proposal" | "contract";
  business: string;
  voice: string | null;
  facts: string;
  title: string | null;
  client: string | null;
  lines: string[];
  total: string | null;
};

const money = (paise: number, currency: string) => `${currency === "INR" ? "₹" : `${currency} `}${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** The instructions for the AI (exported for tests). */
export function documentAiPrompt(c: DocumentAiContext, input: z.infer<typeof documentAiInput>) {
  const what = c.kind === "contract" ? "a service agreement (contract)" : "a business proposal";
  const system = `You write ${what} for ${c.business}, usually a small business or agency in India, to send to a client.
${c.voice ? `\nTone of voice: ${c.voice}\n` : ""}
Business details (the only facts about the business you may use):
${c.facts || "(none given)"}

The document:
- Title: ${c.title || "(none)"}
- Client: ${c.client || "(not chosen yet)"}
- Lines (what is being sold; prices are shown in a table under the text, so don't repeat a price list):
${c.lines.length ? c.lines.map((l) => `  - ${l}`).join("\n") : "  (no lines yet)"}${c.total ? `\n- Total: ${c.total}` : ""}

How to write:
- Format with simple Markdown: "## " before each part's short heading, blank lines between parts, "- " or "1. " for lists, **bold** for a few key words, a table only for things with two or more columns (like a timeline), and "> " for one highlight at most. No HTML, no pictures, no emoji.
${
  c.kind === "contract"
    ? `- Parts, in order: who the agreement is between, the services (scope), what the client provides, fees and payment (refer to the lines and total; never invent amounts), timeline and term, revisions, confidentiality, ownership of work, ending the agreement (notice), limitation of liability, governing law (India, unless told otherwise).
- Clear, fair, everyday English a client can follow. It is a starting draft the business will check, so write [add …] where a detail is needed but not given (notice period, start date, city for jurisdiction).`
    : `- Parts, in order: a short opening that shows you understand the client's goal, the plan (what you will do), what's included (from the lines), timeline, why us (only from the business details), next steps (accept this proposal).
- Warm, confident and specific. Speak to the client as "you" and the business as "we". No hype words.
- Use a few visual blocks where they make the plan easier to take in: ":::steps" for how it works, ":::scope" for what's included, ":::callout" for the timeline. Use ":::stats" only for figures you were given. Don't use more than four blocks, and keep ordinary paragraphs between them. How the text and blocks are written:
${DOCUMENT_BLOCK_GUIDE}`
}
- Never invent prices, discounts, dates, results, statistics, testimonials, names, addresses, phone numbers or links. Where one is needed but missing, write a placeholder in square brackets, e.g. "[add the start date]".
- Write in the language of the request. Use ₹ for prices unless told otherwise.
- Return only the document text in "text": no title line, no signature block (the document adds the signature), no explanation.`;
  const draft = input.draft.trim();
  const prompt = draft
    ? `Current text:\n${draft}\n\n${input.instruction ? `Change it like this: ${input.instruction}` : "Improve it: clearer, better organised and more persuasive. Keep its meaning, facts and any amounts."}`
    : `Write the ${c.kind === "contract" ? "agreement" : "proposal"}${input.instruction ? `. What it's about: ${input.instruction}` : " from the lines above."}`;
  return { system, prompt };
}

/** Reads the document as the person (row-level security decides). */
async function documentAiContext(tx: UserTx, subAccountId: string, documentId: string, brand: BrandContext): Promise<DocumentAiContext> {
  const doc = await getDocument(tx, subAccountId, documentId);
  if (!doc) throw new UserFacingError("Document not found.");
  if (doc.kind !== "proposal" && doc.kind !== "contract") throw new UserFacingError("Only proposals and contracts have text to write.");
  const client = [doc.client?.name, doc.client?.companyName].filter(Boolean).join(", ");
  return {
    kind: doc.kind,
    business: brand.businessName,
    voice: brand.voice ?? null,
    facts: brand.facts.map((f) => `- ${f.name}: ${f.value}`).join("\n"),
    title: doc.title,
    client: client || null,
    lines: (doc.lines ?? []).slice(0, 30).map((l) => `${l.name}${l.qty !== 1 ? ` × ${l.qty}` : ""}${l.description ? ` (${l.description.replace(/\s+/g, " ").slice(0, 300)})` : ""}`),
    total: doc.lines?.length ? money(doc.total, doc.currency) : null,
  };
}

const aiSchema = z.object({ text: z.string().max(DOCUMENT_AI_MAX * 2) });

/**
 * Checks the plan's AI limit and loads the client's key and the document (as the person), calls their AI outside any
 * transaction, then records the usage. Returns the text; nothing is saved.
 */
export async function writeDocumentText(run: Runner, scope: Scope, documentId: string, raw: z.input<typeof documentAiInput>, deps: DocumentAiDeps = {}) {
  const input = documentAiInput.parse(raw);
  const { credential, ctx } = await run(async (tx) => {
    let prepared;
    try {
      prepared = await prepareAiRequest(tx, scope);
    } catch (error) {
      if (isPermissionDenied(error)) throw new UserFacingError("AI writing uses the account's AI key, which needs access to Funnels & Websites. Ask an admin.");
      throw error;
    }
    return { credential: prepared.credential, ctx: await documentAiContext(tx, scope.subAccountId, documentId, prepared.brand) };
  });
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = documentAiPrompt(ctx, input);
  const out = await ai.generate({ system, prompt, schema: aiSchema, name: "document_text" });
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "document_text", inputTokens: out.inputTokens, outputTokens: out.outputTokens }));
  const text = out.data.text
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, DOCUMENT_AI_MAX);
  if (!text) throw new UserFacingError("The AI didn't write anything. Try again with a little more detail.");
  return { text };
}
