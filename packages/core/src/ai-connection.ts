import type { UserTx } from "@asr/db";
import { listAiCredentials, modelOrDefault } from "./ai";
import { listAgencyAiKeysForAccount } from "./ai-gen/providers";
import { AI_PROVIDERS, type AiProvider } from "./ai-providers";
import { isPermissionDenied } from "./errors";

export type AiConnectionKey = { provider: AiProvider; model: string; keyHint: string; updatedAt: Date };
export type AiConnection = {
  /** The account's own keys (Settings → AI). */
  own: AiConnectionKey[];
  /** Its agency's keys, used when the account has none of its own (empty when the viewer can't see them). */
  agency: AiConnectionKey[];
  /** What AI features use right now: the newest own key, else the newest agency key. */
  inUse: (AiConnectionKey & { source: "account" | "agency"; label: string }) | null;
};

const newestFirst = (a: { updatedAt: Date }, b: { updatedAt: Date }) => b.updatedAt.getTime() - a.updatedAt.getTime();

/**
 * One AI connection per client account (docs/AI-CONNECTION.md): page and funnel writing, AI replies, the "Ask AI"
 * automation step, Build with AI and the other helpers all use the account's own key, else its agency's. For managers.
 */
export async function getAiConnection(tx: UserTx, subAccountId: string): Promise<AiConnection> {
  const own = (await listAiCredentials(tx, subAccountId)).map((k) => ({
    provider: k.provider as AiProvider,
    model: k.model,
    keyHint: k.keyHint,
    updatedAt: k.updatedAt,
  }));
  const agency = (
    await listAgencyAiKeysForAccount(tx, subAccountId).catch((error: unknown) => {
      if (isPermissionDenied(error)) return [];
      throw error;
    })
  )
    .filter((k) => k.provider in AI_PROVIDERS)
    .map((k) => ({ provider: k.provider as AiProvider, model: modelOrDefault(k.provider as AiProvider, k.model), keyHint: k.keyHint, updatedAt: k.updatedAt }));
  own.sort(newestFirst);
  agency.sort(newestFirst);
  const pick = own[0] ? { ...own[0], source: "account" as const } : agency[0] ? { ...agency[0], source: "agency" as const } : null;
  return { own, agency, inUse: pick ? { ...pick, label: AI_PROVIDERS[pick.provider].label } : null };
}
