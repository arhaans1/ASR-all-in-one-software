import { getClientIntake, listIntakeUploads } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { IntakeForm } from "@/components/projects/intake-form";
import { PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import {
  connectIntakeGatewayAction,
  finishIntakeVideoAction,
  removeIntakeFileAction,
  saveIntakeSecretAction,
  saveIntakeSectionAction,
  startIntakeVideoAction,
  submitIntakeAction,
  uploadIntakeFileAction,
} from "../intake-actions";

export const metadata = { title: "Onboarding form" };

/** The client's onboarding form (replaces the On-Boarding Worksheet): saves as they type. */
export default async function IntakePage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "onboarding");
  const [intake, uploads] = await asUser((tx) => Promise.all([getClientIntake(tx, subAccountId), listIntakeUploads(tx, subAccountId)]));
  const isClient = ctx.level === "user" && !ctx.modules.includes("projects");
  return (
    <>
      <Link href={`/s/${subAccountId}/onboarding`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Your project
      </Link>
      {!isClient ? (
        <div className="mb-4 rounded-lg border border-brand/20 bg-brand-soft px-4 py-2 text-sm text-brand">You're seeing the client's form. Changes you make here save to their answers.</div>
      ) : null}
      <PageHeader
        eyebrow={ctx.subAccount.name}
        title="Onboarding form"
        description="Tell us about you, your business and your offer. Everything saves as you type, so you can stop and come back any time."
      />
      <IntakeForm
        initial={{ answers: intake.answers, status: intake.status, secretsSaved: intake.secretsSaved, uploads }}
        onSaveSection={saveIntakeSectionAction.bind(null, subAccountId)}
        onSaveSecret={saveIntakeSecretAction.bind(null, subAccountId)}
        onConnectGateway={connectIntakeGatewayAction.bind(null, subAccountId)}
        onSubmit={submitIntakeAction.bind(null, subAccountId)}
        files={{
          onUpload: uploadIntakeFileAction.bind(null, subAccountId),
          onStartVideo: startIntakeVideoAction.bind(null, subAccountId),
          onFinishVideo: finishIntakeVideoAction.bind(null, subAccountId),
          onRemove: removeIntakeFileAction.bind(null, subAccountId),
        }}
      />
    </>
  );
}
