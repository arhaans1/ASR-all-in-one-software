import { agencyAiKeys, aiAgentAccountAccess, aiAgentActions, aiAgentAgencyAccess, aiBrainDocuments, aiBrains, aiVoiceKeys, profiles, subAccounts, type UserTx } from "@asr/db";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { encryptSecret, listAiCredentials } from "./ai";
import {
  BRAIN_DOCUMENT_MAX_CHARS,
  BRAIN_LANGUAGES,
  BRAIN_MAX_DOCUMENTS,
  BRAIN_MAX_FAQS,
  BRAIN_TEXTS,
  VOICE_PROVIDER_KEYS,
  VOICE_PROVIDERS,
  type AiAgentAction,
  type AiAgentProduct,
  type BrainDocument,
  type BrainLanguage,
  type BrainSettings,
  type SavedAiKey,
  type VoiceKeyInfo,
  type VoiceProvider,
} from "./ai-brain-client";
import { call } from "./comm-rpc";
import { isPermissionDenied, UserFacingError } from "./errors";

export * from "./ai-brain-client";

/**
 * The AI brain (docs/AI-BRAIN.md): what the voice Account Manager (trained by the agency) and the Assistant (trained by
 * each client account) know, who may use them, the voice keys they run on and the log of what they did.
 */

/** Whose brain: an agency's own (subAccountId null) or a client account's. */
export type BrainOwner = { agencyId: string; subAccountId: string | null };

// ── Who may use it ──

/** Super admins: what each agency has. Empty for anyone else. */
export async function aiAgentAgencies(tx: UserTx): Promise<Map<string, Record<AiAgentProduct, boolean>>> {
  const rows = await tx.execute<{ agency_id: string; voice: boolean; assistant: boolean }>(sql`select * from app.ai_agent_agencies()`);
  return new Map([...rows].map((r) => [r.agency_id, { voice: r.voice, assistant: r.assistant }]));
}
/** Super admins: turns a product on or off for an agency and everything under it. */
export const setAiAgentAgency = async (tx: UserTx, agencyId: string, product: AiAgentProduct, on: boolean): Promise<void> =>
  void (await call(tx, sql`select app.ai_agent_set_agency_access(${agencyId}::uuid, ${product}, ${on}) as v`));

export type AiAgentAccess = { agency: Record<AiAgentProduct, boolean>; accounts: ({ id: string; name: string } & Record<AiAgentProduct, boolean>)[] };
/** The agency's page: what the agency has, and each client account's own switches. */
export async function getAiAgentAccess(tx: UserTx, agencyId: string): Promise<AiAgentAccess> {
  const [g] = await tx.select({ voice: aiAgentAgencyAccess.voice, assistant: aiAgentAgencyAccess.assistant }).from(aiAgentAgencyAccess).where(eq(aiAgentAgencyAccess.agencyId, agencyId));
  const accounts = await tx
    .select({ id: subAccounts.id, name: subAccounts.name, voice: sql<boolean>`coalesce(${aiAgentAccountAccess.voice}, false)`, assistant: sql<boolean>`coalesce(${aiAgentAccountAccess.assistant}, false)` })
    .from(subAccounts)
    .leftJoin(aiAgentAccountAccess, eq(aiAgentAccountAccess.subAccountId, subAccounts.id))
    .where(and(eq(subAccounts.agencyId, agencyId), isNull(subAccounts.deletedAt)))
    .orderBy(asc(sql`${subAccounts.kind} <> 'internal'`), asc(subAccounts.name));
  return { agency: { voice: g?.voice ?? false, assistant: g?.assistant ?? false }, accounts };
}
const accountChanges = z.array(z.object({ id: z.uuid(), enabled: z.boolean() })).max(2000);
export const setAiAgentAccounts = async (tx: UserTx, agencyId: string, product: AiAgentProduct, changes: z.input<typeof accountChanges>): Promise<void> =>
  void (await call(tx, sql`select app.ai_agent_set_account_access(${agencyId}::uuid, ${product}, ${JSON.stringify(accountChanges.parse(changes))}::jsonb) as v`));

/** What a client account has, for anyone who can open it. */
export async function aiAgentProducts(tx: UserTx, subAccountId: string): Promise<Record<AiAgentProduct, boolean>> {
  return (await call<Record<AiAgentProduct, boolean> | null>(tx, sql`select app.ai_agent_products(${subAccountId}::uuid) as v`)) ?? { voice: false, assistant: false };
}

/** Client accounts with the voice Account Manager on but no voice provider for it, so their clients don't see it yet. Empty for anyone outside the agency's team. */
export const voiceAccountsWithoutKey = async (tx: UserTx, agencyId: string): Promise<string[]> => (await call<string[] | null>(tx, sql`select to_jsonb(app.voice_accounts_without_key(${agencyId}::uuid)) as v`)) ?? [];

// ── Training ──

const text = (max: number, label: string) => z.string().trim().max(max, `Keep "${label}" under ${max.toLocaleString("en-IN")} characters`).default("");
export const brainInput = z.object({
  displayName: text(60, "Name"),
  avatarUrl: z.union([z.literal(""), z.url({ protocol: /^https$/, error: "The photo needs an https:// address" }).max(2000)]).default(""),
  personaName: text(60, "Its own name"),
  language: z.enum(Object.keys(BRAIN_LANGUAGES) as [BrainLanguage, ...BrainLanguage[]]).default("hinglish"),
  greeting: text(500, "Greeting"),
  callNotice: text(300, "Call notice"),
  speakingStyle: text(4000, "Speaking style"),
  naturalTips: text(4000, "How to sound natural"),
  culture: text(4000, "Company culture"),
  brandVoice: text(4000, "Brand voice"),
  businessInfo: text(20000, "Business information"),
  offers: text(20000, "Offers and prices"),
  dos: text(4000, "Always do"),
  donts: text(4000, "Never do"),
  phrases: text(4000, "Example phrases"),
  faqs: z
    .array(z.object({ q: z.string().trim().max(500, "Keep questions under 500 characters"), a: z.string().trim().max(2000, "Keep answers under 2,000 characters") }))
    .max(BRAIN_MAX_FAQS, `Up to ${BRAIN_MAX_FAQS} questions`)
    .default([])
    .transform((list) => list.filter((f) => f.q && f.a)),
  maxCallMinutes: z.coerce.number().int().min(1, "Calls need at least 1 minute").max(60, "Calls can be up to 60 minutes").default(20),
  monthlyMinutes: z.coerce.number().int().min(0).max(100_000).nullable().default(null),
});

const whose = (o: BrainOwner) => and(eq(aiBrains.agencyId, o.agencyId), o.subAccountId ? eq(aiBrains.subAccountId, o.subAccountId) : isNull(aiBrains.subAccountId));

export async function getBrain(tx: UserTx, owner: BrainOwner): Promise<{ id: string | null; settings: BrainSettings; documents: BrainDocument[] }> {
  const [row] = await tx.select().from(aiBrains).where(whose(owner));
  if (!row) return { id: null, settings: brainInput.parse({}), documents: [] };
  const docs = await tx
    .select({ id: aiBrainDocuments.id, title: aiBrainDocuments.title, characters: sql<number>`char_length(${aiBrainDocuments.content})`, media: aiBrainDocuments.mediaAssetId, createdAt: aiBrainDocuments.createdAt })
    .from(aiBrainDocuments)
    .where(eq(aiBrainDocuments.brainId, row.id))
    .orderBy(asc(aiBrainDocuments.createdAt), asc(aiBrainDocuments.id));
  return {
    id: row.id,
    settings: brainInput.parse(row),
    documents: docs.map((d) => ({ id: d.id, title: d.title, characters: Number(d.characters), fromLibrary: d.media !== null, createdAt: d.createdAt.toISOString() })),
  };
}

const refused = (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError("You can't change this training.");
  throw error;
};

/** Saves the fields given and leaves the rest as they are. */
export async function saveBrain(tx: UserTx, owner: BrainOwner, userId: string, input: Partial<z.input<typeof brainInput>>): Promise<string> {
  const all = brainInput.parse(input);
  const values = Object.fromEntries(Object.entries(all).filter(([k]) => input[k as keyof typeof input] !== undefined)) as Partial<typeof all>;
  try {
    const [done] = await tx.update(aiBrains).set({ ...values, updatedBy: userId }).where(whose(owner)).returning({ id: aiBrains.id });
    if (done) return done.id;
    const [made] = await tx.insert(aiBrains).values({ agencyId: owner.agencyId, subAccountId: owner.subAccountId, ...values, updatedBy: userId }).returning({ id: aiBrains.id });
    return made!.id;
  } catch (error) {
    return refused(error);
  }
}

export async function addBrainDocument(tx: UserTx, owner: BrainOwner, userId: string, doc: { title: string; content: string; mediaAssetId?: string | null }): Promise<string> {
  const title = doc.title.trim().slice(0, 200) || "Untitled";
  const content = doc.content.replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!content) throw new UserFacingError("There's no text to learn from in that. Scanned PDFs are pictures: paste the words instead.");
  if (content.length > BRAIN_DOCUMENT_MAX_CHARS) throw new UserFacingError(`That's too long: up to ${BRAIN_DOCUMENT_MAX_CHARS.toLocaleString("en-IN")} characters per document. Split it into parts.`);
  const brainId = (await getBrain(tx, owner)).id ?? (await saveBrain(tx, owner, userId, {}));
  const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(aiBrainDocuments).where(eq(aiBrainDocuments.brainId, brainId));
  if ((n?.n ?? 0) >= BRAIN_MAX_DOCUMENTS) throw new UserFacingError(`Up to ${BRAIN_MAX_DOCUMENTS} documents. Remove one first.`);
  try {
    const [row] = await tx
      .insert(aiBrainDocuments)
      .values({ brainId, agencyId: owner.agencyId, subAccountId: owner.subAccountId, title, content, mediaAssetId: doc.mediaAssetId ?? null, createdBy: userId })
      .returning({ id: aiBrainDocuments.id });
    return row!.id;
  } catch (error) {
    return refused(error);
  }
}

export async function removeBrainDocument(tx: UserTx, owner: BrainOwner, id: string): Promise<void> {
  const rows = await tx
    .delete(aiBrainDocuments)
    .where(and(eq(aiBrainDocuments.id, id), eq(aiBrainDocuments.agencyId, owner.agencyId), owner.subAccountId ? eq(aiBrainDocuments.subAccountId, owner.subAccountId) : isNull(aiBrainDocuments.subAccountId)))
    .returning({ id: aiBrainDocuments.id });
  if (!rows.length) throw new UserFacingError("That document isn't here any more.");
}

/** The words of a Library file the brain can learn from: PDF, Word, or plain text. */
export async function documentText(file: { name: string; mime: string }, data: Uint8Array): Promise<string> {
  const name = file.name.toLowerCase();
  try {
    if (file.mime === "application/pdf" || name.endsWith(".pdf")) {
      const { extractText, getDocumentProxy } = await import("unpdf");
      return (await extractText(await getDocumentProxy(new Uint8Array(data)), { mergePages: true })).text;
    }
    if (name.endsWith(".docx") || file.mime.includes("wordprocessingml")) {
      const mammoth = (await import("mammoth")).default;
      return (await mammoth.extractRawText({ buffer: Buffer.from(data) })).value;
    }
  } catch {
    throw new UserFacingError("Couldn't read that file. It may be damaged or locked with a password.");
  }
  if (file.mime.startsWith("text/") || /\.(txt|md|csv)$/.test(name)) return new TextDecoder().decode(data);
  throw new UserFacingError("It can learn from PDF, Word (.docx) and text files.");
}

// ── Voice keys ──

export async function listVoiceKeys(tx: UserTx, owner: BrainOwner): Promise<VoiceKeyInfo[]> {
  const rows = await tx
    .select({ provider: aiVoiceKeys.provider, keyHint: aiVoiceKeys.keyHint, model: aiVoiceKeys.model, voice: aiVoiceKeys.voice, mind: aiVoiceKeys.mind, mindModel: aiVoiceKeys.mindModel, savedKey: aiVoiceKeys.savedKey, inUse: aiVoiceKeys.inUse })
    .from(aiVoiceKeys)
    .where(and(eq(aiVoiceKeys.agencyId, owner.agencyId), owner.subAccountId ? eq(aiVoiceKeys.subAccountId, owner.subAccountId) : isNull(aiVoiceKeys.subAccountId)))
    .orderBy(asc(aiVoiceKeys.provider));
  // A provider that's no longer offered doesn't break the page.
  return (rows as VoiceKeyInfo[]).filter((r) => r.provider in VOICE_PROVIDERS);
}
/** The owner's AI connections (the agency's keys, or the account's own): they can do the thinking in mixed mode, and some the voice. */
export async function listVoiceMinds(tx: UserTx, owner: BrainOwner): Promise<SavedAiKey[]> {
  if (owner.subAccountId) return (await listAiCredentials(tx, owner.subAccountId)).map(({ provider, keyHint }) => ({ provider, keyHint }));
  return tx.select({ provider: agencyAiKeys.provider, keyHint: agencyAiKeys.keyHint }).from(agencyAiKeys).where(eq(agencyAiKeys.agencyId, owner.agencyId));
}
export const voiceKeyInput = z.object({
  provider: z.enum(VOICE_PROVIDER_KEYS as [VoiceProvider, ...VoiceProvider[]]),
  /** Empty: keep the saved key and change only the rest. A model or voice left out stays too. */
  apiKey: z.union([z.literal(""), z.string().trim().min(20, "That doesn't look like an API key").max(400)]).default(""),
  model: z.string().trim().max(100).regex(/^[\w.:/-]*$/, "Model names use letters, numbers, dots and dashes").optional(),
  voice: z.string().trim().max(100).regex(/^[\w.-]*$/, "That doesn't look like a voice id").optional(),
  /** Use the owner's own key from AI settings, whatever is in apiKey (VOICE_ON_SAVED_KEY). */
  savedKey: z.boolean().default(false),
  /** Who thinks: "" the voice provider itself, else "<AI connection>:<model>" (no model: the one set on that key). Left out: unchanged. */
  mind: z.string().trim().max(130).regex(/^$|^(anthropic|openai|xai|openrouter):[\w.:/-]*$/, "Pick who does the thinking").optional(),
});
export async function saveVoiceKey(tx: UserTx, owner: BrainOwner, input: z.input<typeof voiceKeyInput>): Promise<void> {
  const d = voiceKeyInput.parse(input);
  if (d.savedKey) await call(tx, sql`select app.ai_voice_key_use_saved(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid, ${d.provider}, ${d.model ?? null}, ${d.voice ?? null}) as v`);
  else await call(tx, sql`select app.ai_voice_key_save(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid, ${d.provider}, ${d.apiKey ? encryptSecret(d.apiKey) : null}, ${d.apiKey.slice(-4)}, ${d.model ?? null}, ${d.voice ?? null}) as v`);
  if (d.mind === undefined) return;
  const at = d.mind.indexOf(":");
  const mind = VOICE_PROVIDERS[d.provider].ownMind && at > 0 ? { provider: d.mind.slice(0, at), model: d.mind.slice(at + 1) } : { provider: "", model: "" };
  await call(tx, sql`select app.ai_voice_key_mind(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid, ${d.provider}, ${mind.provider}, ${mind.model}) as v`);
}
export const useVoiceKey = async (tx: UserTx, owner: BrainOwner, provider: string): Promise<void> =>
  void (await call(tx, sql`select app.ai_voice_key_use(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid, ${provider}) as v`));
export const removeVoiceKey = async (tx: UserTx, owner: BrainOwner, provider: string): Promise<void> =>
  void (await call(tx, sql`select app.ai_voice_key_remove(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid, ${provider}) as v`));

// ── What the model reads (the server loads a brain with withService, after the person's own checks) ──

export type LoadedBrain = { settings: BrainSettings; documents: { id: string; title: string; content: string }[] };
export async function loadBrain(service: UserTx, owner: BrainOwner): Promise<LoadedBrain> {
  const row = await call<(Record<string, unknown> & { documents: LoadedBrain["documents"] }) | null>(service, sql`select app.ai_brain_load(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid) as v`);
  if (!row) return { settings: brainInput.parse({}), documents: [] };
  const camel = Object.fromEntries(Object.entries(row).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));
  return { settings: brainInput.parse(camel), documents: row.documents };
}

const LANGUAGE_RULES: Record<BrainLanguage, string> = {
  hinglish: "Use natural Hinglish, the way people in Indian cities talk: Hindi sentences with everyday English words. Follow the other person: if they use only English or only Hindi, switch to that.",
  hindi: "Use simple, everyday Hindi. Keep common English business words as they are. If the other person uses English, switch to English.",
  english: "Use clear, simple Indian English. If the other person uses Hindi or Hinglish, switch to that.",
};

/** The training as prompt text: only the parts that were filled in. Documents are listed by name and looked up when needed. */
export function brainPrompt(brain: LoadedBrain): string {
  const s = brain.settings;
  const parts: string[] = [`## Language\n${LANGUAGE_RULES[s.language]}`];
  for (const f of BRAIN_TEXTS) if (s[f.key]) parts.push(`## ${f.label}\n${s[f.key]}`);
  if (s.faqs.length) parts.push(`## Questions and answers\n${s.faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n\n")}`);
  if (brain.documents.length) parts.push(`## Documents you can look things up in (search_knowledge)\n${brain.documents.map((d) => `- ${d.title}`).join("\n")}`);
  return parts.join("\n\n");
}

const words = (s: string) => s.toLowerCase().normalize("NFKC").match(/[\p{L}\p{M}\p{N}]{2,}/gu) ?? [];
/** The parts of the training that best match a question: simple word matching, which works the same for Hindi, English and Hinglish. */
export function searchBrain(brain: LoadedBrain, query: string, limit = 4): { title: string; text: string }[] {
  const wanted = [...new Set(words(query))];
  if (!wanted.length) return [];
  const chunks: { title: string; text: string }[] = brain.settings.faqs.map((f) => ({ title: f.q, text: f.a }));
  for (const [title, body] of [["Business information", brain.settings.businessInfo], ["Offers and prices", brain.settings.offers], ...brain.documents.map((d) => [d.title, d.content])] as [string, string][]) {
    let part = "";
    for (const line of body.split(/\n+/).flatMap((l) => l.match(/[\s\S]{1,900}(?:\s|$)|[\s\S]{1,900}/g) ?? [])) {
      if (part && part.length + line.length > 1000) {
        chunks.push({ title, text: part.trim() });
        part = "";
      }
      part += `${line}\n`;
    }
    if (part.trim()) chunks.push({ title, text: part.trim() });
  }
  const sets = chunks.map((c) => new Set(words(`${c.title} ${c.text}`)));
  // Words found in few places say more than ones found everywhere.
  const weight = new Map(wanted.map((w) => [w, Math.log(1 + chunks.length / (1 + sets.filter((x) => x.has(w)).length))]));
  return chunks
    .map((c, i) => ({ c, score: wanted.reduce((n, w) => n + (sets[i]!.has(w) ? weight.get(w)! : 0), 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.c);
}

// ── The action log ──

const SECRET_KEY = /(pass(word)?|secret|token|api_?key|authorization|otp|cvv|card)/i;
/** Arguments as they may be kept: no secrets, and long text cut. */
export function loggableArgs(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (depth > 4) return "…";
  if (Array.isArray(value)) return value.slice(0, 30).map((v) => loggableArgs(v, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? "(hidden)" : loggableArgs(v, depth + 1)]));
  return value;
}

/** Writes one action down (withService: nobody can write or change the log themselves). */
export async function logAgentAction(
  service: UserTx,
  a: { subAccountId: string; product: "voice" | "assistant" | "autopilot"; sourceId?: string | null; userId?: string | null; tool: string; summary: string; args?: Record<string, unknown>; ok: boolean; error?: string | null },
): Promise<void> {
  await call(
    service,
    sql`select app.ai_agent_log(${a.subAccountId}::uuid, ${a.product}, ${a.sourceId ?? null}::uuid, ${a.userId ?? null}::uuid, ${a.tool}, ${a.summary}, ${JSON.stringify(loggableArgs(a.args ?? {}))}::jsonb, ${a.ok}, ${a.error ?? null}) as v`,
  );
}

/** What the agents did, newest first: an agency's (RLS: clients they see) or one client account's. */
export async function listAgentActions(tx: UserTx, where: { agencyId?: string; subAccountId?: string; product?: AiAgentAction["product"]; sourceId?: string }, limit = 50): Promise<AiAgentAction[]> {
  const rows = await tx
    .select({
      id: aiAgentActions.id,
      product: aiAgentActions.product,
      tool: aiAgentActions.tool,
      summary: aiAgentActions.summary,
      ok: aiAgentActions.ok,
      error: aiAgentActions.error,
      person: profiles.fullName,
      account: subAccounts.name,
      createdAt: aiAgentActions.createdAt,
    })
    .from(aiAgentActions)
    .innerJoin(subAccounts, eq(subAccounts.id, aiAgentActions.subAccountId))
    .leftJoin(profiles, eq(profiles.id, aiAgentActions.userId))
    .where(
      and(
        where.agencyId ? eq(aiAgentActions.agencyId, where.agencyId) : undefined,
        where.subAccountId ? eq(aiAgentActions.subAccountId, where.subAccountId) : undefined,
        where.product ? eq(aiAgentActions.product, where.product) : undefined,
        where.sourceId ? eq(aiAgentActions.sourceId, where.sourceId) : undefined,
      ),
    )
    .orderBy(desc(aiAgentActions.createdAt))
    .limit(Math.min(limit, 200));
  return rows.map((r) => ({ ...r, product: r.product as AiAgentAction["product"], createdAt: r.createdAt.toISOString() }));
}
