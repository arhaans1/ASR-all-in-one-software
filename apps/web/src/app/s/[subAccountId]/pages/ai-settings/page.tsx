import { redirect } from "next/navigation";

/** Moved to Settings → AI (one AI connection per client account, docs/AI-CONNECTION.md). */
export default async function OldAiSettingsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ openrouter?: string }> }) {
  const { subAccountId } = await params;
  const { openrouter } = await searchParams;
  redirect(`/s/${subAccountId}/settings/ai${openrouter ? `?openrouter=${encodeURIComponent(openrouter)}` : ""}`);
}
