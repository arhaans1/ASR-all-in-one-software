import { aiAgentProducts, canManage, getAiConnection, getBrain, listAgentActions, listVoiceKeys, listVoiceMinds, voiceAccountsWithoutKey } from "@asr/core";
import { notFound } from "next/navigation";
import { AgentActionsCard } from "@/components/ai-brain/actions-card";
import { DocumentsCard, FaqCard, PersonaCard, TrainingCard } from "@/components/ai-brain/training";
import { VoiceNotReady } from "@/components/ai-brain/voice-not-ready";
import { VoiceKeysCard } from "@/components/ai-brain/voice-keys-card";
import { IntentLink as Link } from "@/components/intent-link";
import { PageHeader } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";
import { AccountSettingsTabs } from "../../account-settings-tabs";

export const metadata = { title: "Assistant" };

/** Settings → Assistant: what this business's Assistant is trained on, and what it did (docs/AI-BRAIN.md). */
export default async function AssistantSettingsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();
  const owner = { agencyId: ctx.agency.id, subAccountId };
  const d = await asUser(async (tx) => ({
    products: await aiAgentProducts(tx, subAccountId),
    waiting: ctx.agencyTeam && (await voiceAccountsWithoutKey(tx, ctx.agency.id)).includes(subAccountId),
    brain: await getBrain(tx, owner),
    keys: await listVoiceKeys(tx, owner),
    minds: await listVoiceMinds(tx, owner),
    ai: await getAiConnection(tx, subAccountId),
    actions: await listAgentActions(tx, { subAccountId }, 50),
  }));
  // How calls are made is the agency's business: clients only ever know an Account Manager (docs/VOICE-AGENT.md "What clients see").
  const voice = d.products.voice && ctx.agencyTeam;
  if (!d.products.assistant && !voice) notFound();
  return (
    <>
      <PageHeader title="Assistant" description="Teach your Assistant about your business. It uses your own AI connection, and your agency's when you don't have one." />
      <AccountSettingsTabs subAccountId={subAccountId} active="assistant" ctx={ctx} />
      <div className="max-w-4xl space-y-6">
        {d.products.assistant ? (
          <>
            {d.ai.inUse ? null : (
              <p className="rounded-lg bg-warning/10 p-3 text-sm text-warning">
                No AI is connected yet.{" "}
                <Link href={`/s/${subAccountId}/settings/ai`} className="font-medium underline">
                  Connect one
                </Link>{" "}
                so the Assistant can work.
              </p>
            )}
            <PersonaCard owner={owner} settings={d.brain.settings} voice={false} libraryAccountId={subAccountId} />
            <TrainingCard owner={owner} settings={d.brain.settings} voice={false} />
            <FaqCard owner={owner} faqs={d.brain.settings.faqs} />
            <DocumentsCard owner={owner} documents={d.brain.documents} libraryAccountId={subAccountId} />
          </>
        ) : null}
        {voice ? (
          <>
            {d.waiting ? <VoiceNotReady agencyId={ctx.agency.id}>The Account Manager is on for this account, but the client can&apos;t see or call it yet: no voice provider is connected.</VoiceNotReady> : null}
            <VoiceKeysCard owner={owner} keys={d.keys} minds={d.minds} />
          </>
        ) : null}
        {d.products.assistant ? <AgentActionsCard actions={d.actions} showAccount={false} /> : null}
      </div>
    </>
  );
}
