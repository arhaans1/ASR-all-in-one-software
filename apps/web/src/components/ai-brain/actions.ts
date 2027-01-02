"use server";

import {
  addBrainDocument,
  canManage,
  documentText,
  getLibraryFile,
  listProviderVoices,
  pickProviderVoice,
  removeBrainDocument,
  removeVoiceKey,
  saveBrain,
  saveVoiceKey,
  setAiAgentAccounts,
  useVoiceKey as putVoiceKeyInUse,
  UserFacingError,
  VOICE_PROVIDERS,
  type AiAgentProduct,
  type BrainOwner,
  type ProviderVoice,
  type VoiceProvider,
} from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { readFile } from "@/lib/library-storage";
import { asUser, assertAgencySection, requireSubAccount } from "@/lib/session";

/**
 * Training, documents and voice keys of an AI brain (docs/AI-BRAIN.md): the agency's (subAccountId null) or a client
 * account's. The database decides too (RLS, and app.ai_voice_key_*).
 */

/** The owner as the person may change it: never an agency id taken from the browser for a client account. */
async function allowed(o: BrainOwner): Promise<{ owner: BrainOwner; path: string }> {
  if (o.subAccountId) {
    const ctx = await requireSubAccount(o.subAccountId);
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change this.");
    return { owner: { agencyId: ctx.agency.id, subAccountId: o.subAccountId }, path: `/s/${o.subAccountId}/settings/assistant` };
  }
  await assertAgencySection(o.agencyId, "ai_settings");
  return { owner: { agencyId: o.agencyId, subAccountId: null }, path: `/agency/${o.agencyId}/ai/agents` };
}

export async function saveBrainAction(o: BrainOwner, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { owner, path } = await allowed(o);
    const input: Record<string, unknown> = {};
    for (const key of form.keys()) if (!key.startsWith("$")) input[key] = formText(form, key);
    if (typeof input.faqs === "string") input.faqs = JSON.parse(input.faqs || "[]");
    if ("monthlyMinutes" in input) input.monthlyMinutes = input.monthlyMinutes === "" ? null : input.monthlyMinutes;
    await asUser((tx, user) => saveBrain(tx, owner, user.sub, input));
    revalidatePath(path);
    return { message: "Saved." };
  });
}

/** Learns the words of a file in the Library; the file itself stays where it is. */
export async function addLibraryDocumentAction(o: BrainOwner, libraryAccountId: string, fileId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const { owner, path } = await allowed(o);
    if (owner.subAccountId && owner.subAccountId !== libraryAccountId) throw new UserFacingError("Pick a file from this account's Library.");
    // The person's own read of the file's row (RLS) comes before its bytes.
    const file = await asUser((tx) => getLibraryFile(tx, libraryAccountId, fileId));
    if (!file) throw new UserFacingError("That file isn't in this Library.");
    const bytes = await readFile(file.bucket, file.storage, file.path, 20 * 1024 * 1024);
    if (!bytes) throw new UserFacingError("That file is over 20 MB or can't be read.");
    const content = await documentText(file, bytes);
    await asUser((tx, user) => addBrainDocument(tx, owner, user.sub, { title: file.name, content, mediaAssetId: file.id }));
    revalidatePath(path);
    return null;
  });
}
export async function addTextDocumentAction(o: BrainOwner, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { owner, path } = await allowed(o);
    await asUser((tx, user) => addBrainDocument(tx, owner, user.sub, { title: formText(form, "title"), content: formText(form, "content") }));
    revalidatePath(path);
    return { message: "Added." };
  });
}
export async function removeDocumentAction(o: BrainOwner, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const { owner, path } = await allowed(o);
    await asUser((tx) => removeBrainDocument(tx, owner, id));
    revalidatePath(path);
  });
}

export async function saveVoiceKeyAction(o: BrainOwner, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { owner, path } = await allowed(o);
    const provider = formText(form, "provider") as VoiceProvider;
    await asUser((tx) => saveVoiceKey(tx, owner, { provider, apiKey: formText(form, "apiKey"), savedKey: form.has("savedKey"), model: formText(form, "model"), voice: formText(form, "voice"), ...(form.has("mind") ? { mind: formText(form, "mind") } : {}) }));
    revalidatePath(path);
    return { message: `${VOICE_PROVIDERS[provider].label} saved.` };
  });
}
const voiceDeps = { asPerson: asUser, service: <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn) };
/** Voices of their own account at the provider (cloned ones too) and its public library; the key stays on the server. */
export async function listVoicesAction(o: BrainOwner, provider: VoiceProvider, search: string): Promise<DataResult<ProviderVoice[]>> {
  return runDataAction(async () => listProviderVoices(voiceDeps, (await allowed(o)).owner, provider, search));
}
export async function pickVoiceAction(o: BrainOwner, provider: VoiceProvider, voice: { id: string; name: string; from: string | null }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const { owner, path } = await allowed(o);
    await pickProviderVoice(voiceDeps, owner, provider, { id: String(voice.id), name: String(voice.name), from: voice.from ? String(voice.from) : null });
    revalidatePath(path);
    return null;
  });
}
export async function useVoiceKeyAction(o: BrainOwner, provider: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const { owner, path } = await allowed(o);
    await asUser((tx) => putVoiceKeyInUse(tx, owner, provider));
    revalidatePath(path);
  });
}
export async function removeVoiceKeyAction(o: BrainOwner, provider: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const { owner, path } = await allowed(o);
    await asUser((tx) => removeVoiceKey(tx, owner, provider));
    revalidatePath(path);
  });
}

/** Which client accounts can use a product (the agency's people with AI settings). */
export async function saveAgentAccountsAction(agencyId: string, product: AiAgentProduct, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => setAiAgentAccounts(tx, agencyId, product, JSON.parse(formText(form, "changes") || "[]")));
    revalidatePath(`/agency/${agencyId}/ai/agents`);
    return { message: "Saved." };
  });
}
