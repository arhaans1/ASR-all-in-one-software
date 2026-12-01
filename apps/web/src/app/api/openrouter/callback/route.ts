import { AI_PROVIDERS, exchangeOpenRouterCode, saveAiCredential, UserFacingError } from "@asr/core";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { asUser, requireSubAccount } from "@/lib/session";

export const dynamic = "force-dynamic";

/** OpenRouter returns here with ?code=. Exchange it (PKCE) and save the key for the client account, as the signed-in admin. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const jar = await cookies();
  const saved = jar.get("asr_or_pkce")?.value ?? "";
  jar.delete({ name: "asr_or_pkce", path: "/api/openrouter" });
  const [subAccountId, verifier] = saved.split(".");
  const back = (q: string) => NextResponse.redirect(new URL(subAccountId && /^[0-9a-f-]{36}$/i.test(subAccountId) ? `/s/${subAccountId}/pages/ai-settings?${q}` : "/", url));
  const code = url.searchParams.get("code");
  if (!subAccountId || !verifier || !code) return back("openrouter=expired");
  try {
    const ctx = await requireSubAccount(subAccountId);
    const key = await exchangeOpenRouterCode(code, verifier);
    await asUser((tx) => saveAiCredential(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { provider: "openrouter", model: AI_PROVIDERS.openrouter.defaultModel, apiKey: key }));
    return back("openrouter=connected");
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("openrouter connect failed", error);
    return back("openrouter=failed");
  }
}
