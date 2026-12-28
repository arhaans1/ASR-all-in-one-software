import { randomUUID } from "node:crypto";
import { accountIntakeForm, getClientIntake, getOnboardingVideoFor, getIntakeOverview, intakeLinkRecipients, listFunnels, listIntakeQuestionFiles, listIntakeUploads, ONBOARDING_LOCK_NOTE, onboardingSettings, unreadOnboardingAlertIds } from "@asr/core";
import type { UserClaims, UserTx } from "@asr/db";
import { ClipboardList, Table2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { OnboardingAlertsSeen } from "@/components/onboarding-alerts-seen";
import { IntakeForm } from "@/components/projects/intake-form";
import { IntakeOverviewView } from "@/components/projects/intake-overview";
import { LockedToast } from "@/components/projects/locked-toast";
import { OnboardingLockNote, TeamLockBanner } from "@/components/projects/onboarding-lock";
import { cn } from "@/components/ui/cn";
import { isClientView, loadWorkspace, requireWorkspace } from "@/lib/dashboard-tabs";
import { asUser } from "@/lib/session";
import { questionFileLinkAction, removeQuestionFileAction } from "../../onboarding/question-file-actions";
import {
  connectIntakeGatewayAction,
  removeIntakeFileAction,
  saveIntakeSecretAction,
  saveIntakeSectionAction,
  submitIntakeAction,
} from "../../onboarding/intake-actions";
import { setStepAction } from "../../onboarding/actions";
import { unlockOnboardingAction } from "../../onboarding/lock-actions";
import { applyIntakeTaxAction, connectIntakeGatewayTeamAction, intakeToCamAction, revealIntakeSecretAction, sendIntakeLinkAction } from "../../projects/intake-actions";

export const metadata = { title: "Onboarding" };

/**
 * The Onboarding tab (docs/ONBOARDING-REVAMP.md §3): the onboarding form, which asks for everything the team needs.
 * The team also gets "Responses": the answers, shared logins and what's waiting for them.
 */
export default async function OnboardingTab({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ view?: string; step?: string; locked?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(subAccountId);
  const client = isClientView(ctx);
  const team = !client && ctx.modules.includes("projects");
  const canFill = ctx.modules.includes("onboarding");
  const view = team && (sp.view === "responses" || !canFill) ? "responses" : "form";
  const base = `/s/${subAccountId}/dashboard/onboarding`;

  // Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): the team sees that the client is held here, and
  // can open the app by hand (the database checks who may).
  const teamLock =
    !client && ctx.onboardingLock === "locked" && ctx.subAccount.kind === "client" && ctx.subAccount.management === "managed" ? (
      <TeamLockBanner unlock={team || ctx.level === "agency_owner" || ctx.level === "platform_admin" ? unlockOnboardingAction.bind(null, subAccountId) : null} />
    ) : null;

  const toggle = team && canFill ? (
    <div className="mb-4 inline-flex rounded-lg border border-line bg-surface p-0.5" role="tablist" aria-label="Onboarding view">
      {([
        ["form", "Form", ClipboardList, base],
        ["responses", "Responses & logins", Table2, `${base}?view=responses`],
      ] as const).map(([key, label, Icon, href]) => (
        <Link key={key} href={href} role="tab" aria-selected={view === key} className={cn("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm", view === key ? "bg-brand-soft font-medium text-brand" : "text-muted hover:text-ink")}>
          <Icon className="size-4" /> {label}
        </Link>
      ))}
    </div>
  ) : null;

  // Either view shows the team the client's answers, so opening the page clears the person's own "submitted" and
  // "finished onboarding" alerts. Never while logged in as them: they haven't seen anything.
  const alertsToClear = async (tx: UserTx, user: UserClaims) => (client || user.imp ? [] : unreadOnboardingAlertIds(tx, subAccountId, user.sub));

  if (view === "responses") {
    const [overview, funnels, recipients, unread] = await asUser((tx, user) => Promise.all([getIntakeOverview(tx, subAccountId), listFunnels(tx, subAccountId), intakeLinkRecipients(tx, subAccountId), alertsToClear(tx, user)]));
    return (
      <>
        <OnboardingAlertsSeen subAccountId={subAccountId} ids={unread} />
        {teamLock}
        {toggle}
        <IntakeOverviewView
          subAccountId={subAccountId}
          intake={overview}
          funnels={funnels.map((f) => ({ id: f.id, name: f.name }))}
          defaultFunnelId={funnels.find((f) => f.type === "cam")?.id ?? funnels[0]?.id ?? null}
          recipients={recipients}
          actions={{
            fileLink: questionFileLinkAction.bind(null, subAccountId),
            sendLink: sendIntakeLinkAction.bind(null, subAccountId),
            reveal: revealIntakeSecretAction.bind(null, subAccountId),
            applyTax: applyIntakeTaxAction.bind(null, subAccountId),
            connectGateway: connectIntakeGatewayTeamAction.bind(null, subAccountId),
            toCam: intakeToCamAction.bind(null, subAccountId),
          }}
        />
      </>
    );
  }

  const [intake, uploads, form, questionFiles, unread] = await asUser((tx, user) =>
    Promise.all([getClientIntake(tx, subAccountId), listIntakeUploads(tx, subAccountId), accountIntakeForm(tx, subAccountId), listIntakeQuestionFiles(tx, subAccountId), alertsToClear(tx, user)]),
  );
  const settings = onboardingSettings(ctx.agency.branding);
  const lockChecklist = ctx.onboardingLocked ? (await loadWorkspace(subAccountId)).checklist : null;
  const lockVideo = ctx.onboardingLocked ? await asUser((tx, user) => getOnboardingVideoFor(tx, user.sub, subAccountId)).catch(() => null) : null;
  return (
    <>
      <OnboardingAlertsSeen subAccountId={subAccountId} ids={unread} />
      {teamLock}
      {lockChecklist && sp.locked ? <LockedToast key={randomUUID()} message={ONBOARDING_LOCK_NOTE} /> : null}
      {lockChecklist ? <OnboardingLockNote checklist={lockChecklist} onTick={setStepAction.bind(null, subAccountId)} video={!!lockVideo?.url} /> : null}
      {toggle}
      {!client ? <div className="mb-4 rounded-lg border border-brand/20 bg-brand-soft px-4 py-2 text-sm text-brand">You&apos;re seeing the client&apos;s form. Changes you make here save to their answers.</div> : null}
      <IntakeForm
        subAccountId={subAccountId}
        initial={{ answers: intake.answers, status: intake.status, secretsSaved: intake.secretsSaved, uploads }}
        startStep={sp.step}
        form={form.sections}
        uploadKinds={form.uploads}
        questionFiles={{
          initial: questionFiles,
          actions: {
            onRemove: removeQuestionFileAction.bind(null, subAccountId),
            onLink: questionFileLinkAction.bind(null, subAccountId),
          },
        }}
        meta={{ agencyName: ctx.agency.name, businessId: settings.metaBusinessId, instructions: settings.metaInstructions, videoUrl: settings.metaVideoUrl }}
        onSaveSection={saveIntakeSectionAction.bind(null, subAccountId)}
        onSaveSecret={saveIntakeSecretAction.bind(null, subAccountId)}
        onConnectGateway={connectIntakeGatewayAction.bind(null, subAccountId)}
        onSubmit={submitIntakeAction.bind(null, subAccountId)}
        files={{
          onRemove: removeIntakeFileAction.bind(null, subAccountId),
        }}
      />
    </>
  );
}
