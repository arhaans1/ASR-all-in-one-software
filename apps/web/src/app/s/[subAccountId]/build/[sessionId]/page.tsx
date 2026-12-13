import { AI_PROVIDERS, getAiConnection, type AiProvider } from "@asr/core";
import { notFound } from "next/navigation";
import { Builder } from "@/components/ai-builder/builder";
import { loadBuildState } from "@/lib/ai-builder/state";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Build with AI" };

/** One build (docs/AI-BUILDER.md): chat on the left, the live preview of its drafts on the right. */
export default async function BuildPage({ params, searchParams }: { params: Promise<{ subAccountId: string; sessionId: string }>; searchParams: Promise<{ q?: string | string[] }> }) {
  const { subAccountId, sessionId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) notFound();
  await requireModule(subAccountId, "funnels");
  const [state, connection] = await Promise.all([
    asUser((tx) => loadBuildState(tx, subAccountId, sessionId)),
    // The AI keys are for managers; others just use the account's default.
    asUser((tx) => getAiConnection(tx, subAccountId)).catch(() => null),
  ]);
  if (!state) notFound();
  const keys = (connection?.own ?? []).map((k) => ({ provider: k.provider, label: AI_PROVIDERS[k.provider as AiProvider]?.label ?? k.provider, model: k.model }));
  const q = (await searchParams).q;
  return <Builder subAccountId={subAccountId} initial={state} keys={keys} agencyAi={connection ? connection.agency === "included" : true} firstPrompt={typeof q === "string" ? q.slice(0, 20_000) : undefined} />;
}
