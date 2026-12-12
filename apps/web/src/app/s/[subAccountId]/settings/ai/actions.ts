"use server";

import {
  AI_PROVIDERS,
  canManage,
  createApiToken,
  deleteAiCredential,
  openRouterAuthUrl,
  revokeApiToken,
  saveAiCredential,
  setAiModel,
  type AiProvider,
} from "@asr/core";
import { createHash, randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

/** Settings → AI (docs/AI-CONNECTION.md): the account's own AI keys and its AI app (MCP) connection links. Admins only. */
const base = (subAccountId: string) => `/s/${subAccountId}/settings/ai`;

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
      revalidatePath(base(subAccountId));
      return { message: `${label} model saved.` };
    }
    await asUser((tx) => saveAiCredential(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { provider, model: formText(form, "model"), apiKey }));
    revalidatePath(base(subAccountId));
    return { message: `${label} key saved.` };
  });
}

export async function deleteAiKeyAction(subAccountId: string, provider: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => deleteAiCredential(tx, subAccountId, provider));
    revalidatePath(base(subAccountId));
  });
}

// ── MCP access keys (admins) ────────────────────────────────────────────────────────

export async function createMcpKeyAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const { token } = await asUser((tx) => createApiToken(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name")));
    revalidatePath(base(subAccountId));
    return { link: `${await requestOrigin()}/api/mcp/${token}`, message: "Connection link created. Copy it now: it won't be shown again." };
  });
}

export async function revokeMcpKeyAction(subAccountId: string, tokenId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => revokeApiToken(tx, subAccountId, tokenId));
    revalidatePath(base(subAccountId));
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
