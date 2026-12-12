import type { UserTx } from "@asr/db";
import { listAiCredentials } from "./ai";
import { agencyAiState, type AgencyAiState } from "./ai-gen/providers";
import { AI_PROVIDERS, type AiProvider } from "./ai-providers";
import { isPermissionDenied } from "./errors";

export type AiConnectionKey = { provider: AiProvider; model: string; keyHint: string; updatedAt: Date };
export type AiConnection = {
  /** The account's own keys (Settings → AI). */
  own: AiConnectionKey[];
  /**
   * Its agency's AI, without the key details: "included" (used when the account has no key of its own), "off" (the
   * agency turned it off for this account) or "none" (the agency has no key, or the viewer can't see it).
   */
  agency: AgencyAiState;
  /** What AI features use right now: the newest own key, else the agency's AI when it is included. */
  inUse: ({ source: "account"; label: string } & AiConnectionKey) | { source: "agency"; label: string } | null;
};

/**
 * One AI connection per client account (docs/AI-CONNECTION.md): page and funnel writing, AI replies, the "Ask AI"
 * automation step, Build with AI and the other helpers all use the account's own key, else its agency's (where the agency
 * allows it for this account). For managers.
 */
export async function getAiConnection(tx: UserTx, subAccountId: string): Promise<AiConnection> {
  const own = (await listAiCredentials(tx, subAccountId))
    .map((k) => ({ provider: k.provider as AiProvider, model: k.model, keyHint: k.keyHint, updatedAt: k.updatedAt }))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const agency = await agencyAiState(tx, subAccountId).catch((error: unknown) => {
    if (isPermissionDenied(error)) return "none" as const;
    throw error;
  });
  const inUse: AiConnection["inUse"] = own[0]
    ? { ...own[0], source: "account", label: AI_PROVIDERS[own[0].provider].label }
    : agency === "included"
      ? { source: "agency", label: "Your agency's AI" }
      : null;
  return { own, agency, inUse };
}
