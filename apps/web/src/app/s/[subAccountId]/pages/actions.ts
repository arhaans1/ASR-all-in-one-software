"use server";

import {
  addPopupForm,
  setFunnelBookDelay,
  AI_PROVIDERS,
  canManage,
  copySectionToPage,
  openRouterAuthUrl,
  aiPromptInput,
  createApiToken,
  createGlobalSection,
  deleteGlobalSection,
  listGlobalSections,
  renameGlobalSection,
  type GlobalSection,
  type Section,
  revokeApiToken,
  createAiClient,
  createHtmlPage,
  createPage,
  deleteAiCredential,
  deletePage,
  duplicatePage,
  emptyPage,
  getAccountBrandKit,
  generatePage,
  getPage,
  listPages,
  prepareAiRequest,
  publishPage,
  recordAiUsage,
  rewriteSection,
  saveAiCredential,
  saveHtmlPage,
  setAiModel,
  savePageContent,
  unpublishPage,
  updatePageDetails,
  writeNewSection,
  type AiProvider,
  type PageContent,
  type SectionType,
  type StoredSection,
} from "@asr/core";
import { createHash, randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule, requireSubAccount } from "@/lib/session";
import { purgeAccountPages } from "@/lib/public-cache";

const base = (subAccountId: string) => `/s/${subAccountId}/pages`;

async function scopeFor(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  return { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
}

/**
 * Runs one AI request in three steps so the slow model call happens outside any database
 * transaction: (1) check limits and load the client's key, (2) call their AI provider,
 * (3) record the usage.
 */
async function withAi<T extends { usage: { inputTokens: number; outputTokens: number } }>(
  subAccountId: string,
  feature: string,
  run: (ai: ReturnType<typeof createAiClient>, brand: Awaited<ReturnType<typeof prepareAiRequest>>["brand"]) => Promise<T>,
  provider?: AiProvider,
): Promise<T> {
  const scope = await scopeFor(subAccountId);
  const { credential, brand } = await asUser((tx) => prepareAiRequest(tx, scope, provider));
  const ai = createAiClient(credential);
  const result = await run(ai, brand);
  await asUser((tx) =>
    recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens }),
  );
  return result;
}

export async function createPageAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let pageId = "";
  const state = await runAction(async () => {
    const scope = await scopeFor(subAccountId);
    const mode = formText(form, "mode");
    if (mode === "blank") {
      const created = await asUser(async (tx) => {
        // Blank pages start in the brand kit's main colour and font (docs/BRAND-KIT.md).
        const kit = await getAccountBrandKit(tx, subAccountId);
        return createPage(tx, scope, { title: formText(form, "title") || "Untitled page", slug: formText(form, "slug") || undefined, content: emptyPage(kit.primaryColor ?? undefined, kit.font) });
      });
      pageId = created.id;
      return;
    }
    const prompt = aiPromptInput.parse(formText(form, "prompt"));
    const generated = await withAi(subAccountId, "page", (ai, brand) => generatePage(ai, brand, prompt));
    const created = await asUser((tx) => createPage(tx, scope, { title: formText(form, "title") || generated.title, slug: formText(form, "slug") || undefined, content: generated.content }));
    pageId = created.id;
  });
  if (state?.error) return state;
  revalidatePath(base(subAccountId));
  redirect(`${base(subAccountId)}/${pageId}`);
}

/**
 * Saves the editor's draft. `editedGlobals`: the global sections changed in this editor (docs/FUNNELS.md "Global
 * sections"); the others are brought up to date and returned in `sections` when they were stale.
 */
export async function savePageAction(subAccountId: string, pageId: string, content: PageContent, editedGlobals: string[] = []): Promise<DataResult<{ sections: StoredSection[] | null }>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    // The page's tracking code is saved from its own screen; the editor's copy may be stale.
    const { headCode: _h, bodyCode: _b, ...rest } = content;
    return asUser((tx) => savePageContent(tx, subAccountId, pageId, rest, { editedGlobals: editedGlobals.slice(0, 40) }));
  });
}

/** The watch page's "Book your call" delay: stored once, as its funnel's setting (docs/FUNNELS.md). Live straight away. */
export async function setFunnelBookDelayAction(subAccountId: string, funnelId: string, minutes: number | string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const saved = await asUser((tx) => setFunnelBookDelay(tx, subAccountId, funnelId, minutes));
    revalidatePath(`/s/${subAccountId}/funnels/${funnelId}`);
    return saved;
  });
}

export type GlobalSectionItem = { id: string; name: string; label: string; section: Section; pageCount: number };
const globalItem = (g: GlobalSection): GlobalSectionItem => ({ id: g.id, name: g.name, label: g.label, section: g.section, pageCount: g.pageCount });

export async function listGlobalSectionsAction(subAccountId: string): Promise<DataResult<GlobalSectionItem[]>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    return (await asUser((tx) => listGlobalSections(tx, subAccountId))).map(globalItem);
  });
}

/** Makes one of the page's (saved) sections a global section. */
export async function createGlobalSectionAction(subAccountId: string, pageId: string, sectionId: string, name: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    return asUser((tx) => createGlobalSection(tx, scope, pageId, sectionId, name));
  });
}

export async function renameGlobalSectionAction(subAccountId: string, id: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => renameGlobalSection(tx, subAccountId, id, name));
    return null;
  });
}

/** Deletes a global section; pages keep their copies as their own. */
export async function deleteGlobalSectionAction(subAccountId: string, id: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const n = await asUser((tx) => deleteGlobalSection(tx, subAccountId, id));
    revalidatePath(base(subAccountId));
    return n;
  });
}

/** Saves a website page's draft HTML. */
export async function saveHtmlPageAction(subAccountId: string, pageId: string, html: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => saveHtmlPage(tx, subAccountId, pageId, html));
    return null;
  });
}

/** A new website page from pasted HTML (AI apps can also build these through MCP). */
export async function createHtmlPageAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let pageId = "";
  const state = await runAction(async () => {
    const scope = await scopeFor(subAccountId);
    const created = await asUser((tx) => createHtmlPage(tx, scope, { title: formText(form, "title") || "Website page", slug: formText(form, "slug") || undefined, html: String(form.get("html") ?? "") }));
    pageId = created.id;
  });
  if (state?.error) return state;
  revalidatePath(base(subAccountId));
  redirect(`${base(subAccountId)}/${pageId}`);
}

/** Creates the usual opt-in form as the page's popup (buttons linking to "#popup" open it). */
export async function addPopupFormAction(subAccountId: string, pageId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const formId = await asUser((tx) => addPopupForm(tx, scope, pageId));
    revalidatePath(`${base(subAccountId)}/${pageId}`);
    return formId;
  });
}

export async function rewriteSectionAction(
  subAccountId: string,
  pageId: string,
  sectionId: string,
  instruction: string,
): Promise<DataResult<StoredSection>> {
  return runDataAction(async () => {
    const page = await asUser((tx) => getPage(tx, subAccountId, pageId));
    if (!page) throw new Error("Page not found");
    const text = aiPromptInput.parse(instruction);
    const { section } = await withAi(subAccountId, "section", (ai, brand) => rewriteSection(ai, brand, page.content, sectionId, text));
    return section;
  });
}

export async function newSectionAction(
  subAccountId: string,
  pageId: string,
  instruction: string,
  type: SectionType | null,
): Promise<DataResult<StoredSection>> {
  return runDataAction(async () => {
    const page = await asUser((tx) => getPage(tx, subAccountId, pageId));
    if (!page) throw new Error("Page not found");
    const text = aiPromptInput.parse(instruction);
    const { section } = await withAi(subAccountId, "section", (ai, brand) => writeNewSection(ai, brand, page.content, text, type ?? undefined));
    return section;
  });
}

export async function publishPageAction(subAccountId: string, pageId: string, publish: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => (publish ? publishPage(tx, subAccountId, pageId) : unpublishPage(tx, subAccountId, pageId)));
    purgeAccountPages(subAccountId);
    revalidatePath(base(subAccountId));
    return null;
  });
}

export async function updatePageDetailsAction(subAccountId: string, pageId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => updatePageDetails(tx, subAccountId, pageId, { title: formText(form, "title"), slug: formText(form, "slug") }));
    // A new address is live at once, and the old one's cached copy goes (docs/FUNNELS.md "Speed").
    purgeAccountPages(subAccountId);
    revalidatePath(`${base(subAccountId)}/${pageId}`);
  });
}

/** "Duplicate" (docs/DUPLICATE.md): a draft copy of the saved page; the editor opens it. */
export async function duplicatePageAction(subAccountId: string, pageId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const copy = await asUser((tx) => duplicatePage(tx, scope, pageId));
    revalidatePath(base(subAccountId));
    return copy.id;
  });
}

/** The account's other section pages, for "Copy to another page" in the editor. */
export async function copyTargetsAction(subAccountId: string, pageId: string): Promise<DataResult<{ id: string; title: string; slug: string }[]>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    const all = await asUser((tx) => listPages(tx, subAccountId));
    return all.filter((p) => p.id !== pageId && !p.isHtml).map((p) => ({ id: p.id, title: p.title, slug: p.slug }));
  });
}

/** Copies a section of the (just saved) page to another page's draft, at the top or the end. */
export async function copySectionAction(subAccountId: string, pageId: string, sectionId: string, toPageId: string, where: "top" | "end"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => copySectionToPage(tx, subAccountId, { fromPageId: pageId, sectionId, toPageId, position: where === "top" ? 0 : undefined }));
    revalidatePath(`${base(subAccountId)}/${toPageId}`);
    return null;
  });
}

export async function deletePageAction(subAccountId: string, pageId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await scopeFor(subAccountId);
    await asUser((tx) => deletePage(tx, subAccountId, pageId));
  });
  if (state?.error) return state;
  purgeAccountPages(subAccountId);
  revalidatePath(base(subAccountId));
  redirect(base(subAccountId));
}

// ── AI keys (admins) ────────────────────────────────────────────────────────────────

export async function saveAiKeyAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const provider = formText(form, "provider") as AiProvider;
    const apiKey = formText(form, "apiKey");
    const label = AI_PROVIDERS[provider]?.label ?? "AI";
    // A saved key's model can be changed without pasting the key again.
    if (!apiKey && form.get("keepKey") === "1") {
      await asUser((tx) => setAiModel(tx, subAccountId, provider, formText(form, "model")));
      revalidatePath(`${base(subAccountId)}/ai-settings`);
      return { message: `${label} model saved.` };
    }
    await asUser((tx) => saveAiCredential(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { provider, model: formText(form, "model"), apiKey }));
    revalidatePath(`${base(subAccountId)}/ai-settings`);
    return { message: `${label} key saved.` };
  });
}

export async function deleteAiKeyAction(subAccountId: string, provider: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => deleteAiCredential(tx, subAccountId, provider));
    revalidatePath(`${base(subAccountId)}/ai-settings`);
  });
}

// ── MCP access keys (admins) ────────────────────────────────────────────────────────

export async function createMcpKeyAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const { token } = await asUser((tx) => createApiToken(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name")));
    revalidatePath(`${base(subAccountId)}/ai-settings`);
    return { link: `${await requestOrigin()}/api/mcp/${token}`, message: "Connection link created. Copy it now: it won't be shown again." };
  });
}

export async function revokeMcpKeyAction(subAccountId: string, tokenId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => revokeApiToken(tx, subAccountId, tokenId));
    revalidatePath(`${base(subAccountId)}/ai-settings`);
  });
}

/** One-click "Connect with OpenRouter" (PKCE): remembers the verifier in a short-lived cookie, then sends the person to approve. */
export async function connectOpenRouterAction(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) throw new Error("Only admins can manage AI keys.");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  (await cookies()).set("asr_or_pkce", `${subAccountId}.${verifier}`, { httpOnly: true, secure: true, sameSite: "lax", maxAge: 600, path: "/api/openrouter" });
  redirect(openRouterAuthUrl(`${await requestOrigin()}/api/openrouter/callback`, challenge));
}
