import { getAiAgentAccess, getBrain, isPlatformOwner, listAgentActions, listCallRecordings, listSubAccounts, listVoiceCalls, listVoiceKeys, listVoiceMinds, voiceAccountsWithoutKey, voiceUsage } from "@asr/core";
import { AgentAccountsCard } from "@/components/ai-brain/accounts-card";
import { AgentActionsCard } from "@/components/ai-brain/actions-card";
import { DocumentsCard, FaqCard, PersonaCard, TrainingCard } from "@/components/ai-brain/training";
import { VoiceNotReady } from "@/components/ai-brain/voice-not-ready";
import { VoiceKeysCard } from "@/components/ai-brain/voice-keys-card";
import { TestCallButton, VoiceUsageCard } from "@/components/voice-agent/voice-calls";
import { PageHeader, SettingsLayout } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";

export const metadata = { title: "AI agents" };

/** The voice Account Manager's training, voice provider and accounts, and which accounts have the Assistant (docs/AI-BRAIN.md). */
export default async function AgencyAgentsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencySection(agencyId, "ai_settings");
  const owner = { agencyId, subAccountId: null };
  const d = await asUser(async (tx) => {
    const calls = await listVoiceCalls(tx, { agencyId, limit: 15 });
    const ids = calls.flatMap((c) => c.recordingId ?? []);
    return {
    calls,
    recordings: ids.length ? await listCallRecordings(tx, { agencyId, ids }) : [],
    usage: await voiceUsage(tx, agencyId),
    access: await getAiAgentAccess(tx, agencyId),
    waiting: await voiceAccountsWithoutKey(tx, agencyId),
    brain: await getBrain(tx, owner),
    keys: await listVoiceKeys(tx, owner),
    minds: await listVoiceMinds(tx, owner),
    actions: await listAgentActions(tx, { agencyId }, 30),
    subs: await listSubAccounts(tx, agencyId),
    platformOwner: await isPlatformOwner(tx),
    };
  });
  const canEdit = ctx.permissions.includes("ai_settings.manage") || (ctx.role === "platform_admin" && d.platformOwner);
  // The agency's own workspace: where its Library files are.
  const library = d.subs.find((s) => s.kind === "internal")?.id ?? null;
  const waiting = d.access.accounts.filter((a) => d.waiting.includes(a.id)).map((a) => a.name);
  const accounts = (p: "voice" | "assistant") => d.access.accounts.map((a) => ({ id: a.id, name: a.name, enabled: a[p] }));
  return (
    <>
      <PageHeader
        back={{ href: `/agency/${agencyId}/ai`, label: "AI settings" }}
        title="AI agents"
        description="Train the Account Manager that answers your clients' calls, connect its voice, and pick which client accounts have it and the Assistant. Each client trains their own Assistant in their Settings."
        actions={canEdit && d.access.agency.voice ? <TestCallButton agencyId={agencyId} name={d.brain.settings.displayName || "Account Manager"} ready={d.keys.some((k) => k.inUse)} /> : undefined}
      />
      {waiting.length ? (
        <div className="mb-4">
          <VoiceNotReady agencyId={agencyId}>
            {`The Account Manager is on for ${waiting.length === 1 ? waiting[0] : `${waiting.length} client accounts`}, but clients can't see or call it yet: no voice provider is connected. Once one is, they find it in Team Chat → Call Account Manager. Your own team doesn't see it there; use Test call here.`}
          </VoiceNotReady>
        </div>
      ) : null}
      {canEdit ? null : (
        <p role="status" className="mb-4 rounded-lg border border-line bg-surface-muted px-3 py-2 text-sm text-muted">
          View only: only the platform owner and this agency&apos;s people with the AI settings permission can change these.
        </p>
      )}
      <fieldset disabled={!canEdit} className="min-w-0">
        <SettingsLayout
          sections={[
            { id: "accounts-voice", label: "Accounts" },
            { id: "voice", label: "Voice provider" },
            { id: "persona", label: "Who it is" },
            { id: "training", label: "Training" },
            { id: "faqs", label: "Questions and answers" },
            { id: "documents", label: "Documents" },
            { id: "accounts-assistant", label: "Assistant" },
            { id: "calls", label: "Calls and minutes" },
            { id: "actions", label: "Actions taken" },
          ]}
        >
          <AgentAccountsCard agencyId={agencyId} product="voice" on={d.access.agency.voice} accounts={accounts("voice")} />
          <VoiceKeysCard owner={owner} keys={d.keys} minds={d.minds} />
          <PersonaCard owner={owner} settings={d.brain.settings} voice libraryAccountId={library} />
          <TrainingCard owner={owner} settings={d.brain.settings} voice />
          <FaqCard owner={owner} faqs={d.brain.settings.faqs} />
          <DocumentsCard owner={owner} documents={d.brain.documents} libraryAccountId={library} />
          <AgentAccountsCard agencyId={agencyId} product="assistant" on={d.access.agency.assistant} accounts={accounts("assistant")} />
          <VoiceUsageCard usage={d.usage} calls={d.calls} recordings={d.recordings} />
          <AgentActionsCard actions={d.actions} showAccount />
        </SettingsLayout>
      </fieldset>
    </>
  );
}
