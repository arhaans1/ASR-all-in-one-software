import { agencyLibraryAccountId, DELIVERY_STARTERS, funnelTypeChoices, getAgencyDelivery, getAgencyOnboardingVideo, getAgencyIntakeForm, getAgencyOnboardingSteps, listAgencyFunnelTypes } from "@asr/core";
import { notFound } from "next/navigation";
import { FormDialog } from "@/components/form-dialog";
import { Card, CardBody, CardHeader, Field, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { createFunnelTypeAction, saveOnboardingVideoAction } from "./actions";
import { LibraryTemplateEditor, StartDelivery } from "./editor";
import { FunnelTypesList } from "./funnel-types";
import { IntakeFormEditor } from "./intake-form-editor";
import { OnboardingStepsEditor } from "./onboarding-steps";
import { OnboardingVideoForm } from "./onboarding-video";

export const metadata = { title: "Client delivery" };

/**
 * Client delivery (docs/ONBOARDING-REVAMP.md §9): how this agency delivers to its managed client accounts. Starts from
 * a built-in starter (a copy the agency then owns) or blank. Parts: the Library folder template, and the funnel types
 * with their task templates.
 */
export default async function ClientDeliveryPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencySection(agencyId, "client_delivery");
  if (!ctx.permissions.includes("client_delivery.manage")) notFound();
  const [delivery, funnels, onboarding, intakeForm, video, libraryAccount] = await asUser(
    async (tx) =>
      [
        await getAgencyDelivery(tx, agencyId),
        await listAgencyFunnelTypes(tx, agencyId, { includeArchived: true }),
        await getAgencyOnboardingSteps(tx, agencyId),
        await getAgencyIntakeForm(tx, agencyId),
        await getAgencyOnboardingVideo(tx, agencyId),
        await agencyLibraryAccountId(tx, agencyId),
      ] as const,
  );
  const choices = funnelTypeChoices(funnels.types);
  return (
    <>
      <PageHeader title="Client delivery" description="Your process for client accounts you manage: the folders every new client gets in their Library, their onboarding steps, and the funnel types you build with their tasks. Self-managed accounts don't use any of this." />
      {!delivery.exists ? (
        <StartDelivery agencyId={agencyId} starters={Object.entries(DELIVERY_STARTERS).map(([key, label]) => ({ key, label }))} />
      ) : (
        <Card>
          <CardHeader
            title="Library folders"
            description={`The top tabs and the folders inside them that every new managed client gets.${delivery.starter ? ` Started from "${DELIVERY_STARTERS[delivery.starter]}".` : ""} Fixed folders can't be deleted by clients; you can rename or hide them per account.`}
          />
          <CardBody>
            <LibraryTemplateEditor agencyId={agencyId} initial={delivery.libraryFolders} />
          </CardBody>
        </Card>
      )}
      {delivery.exists ? (
        <Card className="mt-6">
          <CardHeader
            title="Onboarding steps"
            description="What a new client gives you before work starts, in order. The onboarding form ticks its steps itself; clients tick link and custom steps. Required steps keep the Project overview locked for the client until they're done."
          />
          <CardBody>
            <OnboardingStepsEditor key={JSON.stringify(onboarding.steps)} agencyId={agencyId} initial={onboarding.steps} customised={onboarding.customised} />
          </CardBody>
        </Card>
      ) : null}
      {delivery.exists ? (
        <Card className="mt-6">
          <CardHeader
            title="Onboarding video"
            description="A short explainer that plays over the app, the rest blurred behind it, the first time a client signs in to an account locked until onboarding is complete. They continue to their onboarding form from it and can replay it from the Onboarding tab. No video: they go straight to the form."
          />
          <CardBody>
            <OnboardingVideoForm action={saveOnboardingVideoAction.bind(null, agencyId)} initial={video.url} initialPoster={video.posterUrl} libraryAccountId={libraryAccount} />
          </CardBody>
        </Card>
      ) : null}
      {delivery.exists ? (
        <Card className="mt-6">
          <CardHeader
            title="Onboarding form"
            description="The questions a client answers in their Onboarding tab, section by section. Rename, reorder or remove the built-in ones and add your own. The domain, payment and Meta sections and the file uploads show only while their onboarding step is in the list above."
          />
          <CardBody>
            <IntakeFormEditor key={JSON.stringify(intakeForm.sections)} agencyId={agencyId} initial={intakeForm.sections} customised={intakeForm.customised} />
          </CardBody>
        </Card>
      ) : null}
      <Card className="mt-6">
        <CardHeader
          title="Funnel types"
          description="What you can build for a client. Each launches a project with the Client Onboarding steps and then the type's own tasks. Archived types stay on the accounts that have them."
          actions={
            <FormDialog trigger="New funnel type" triggerVariant="secondary" triggerSize="sm" title="New funnel type" description="Name it, then list its phases and tasks." action={createFunnelTypeAction.bind(null, agencyId)} submitLabel="Create">
              <Field label="Name" name="name" required maxLength={80} placeholder="e.g. Workshop funnel" />
              <Field label="Project name (optional)" name="projectName" maxLength={120} placeholder="Defaults to the name + “Funnel”" />
              <SelectField label="Start from" name="copyFrom" defaultValue="">
                <option value="">No tasks yet</option>
                {choices.map((t) => (
                  <option key={t.key} value={t.key}>
                    A copy of {t.name} ({t.taskCount} tasks)
                  </option>
                ))}
              </SelectField>
            </FormDialog>
          }
        />
        <CardBody>
          <FunnelTypesList key={choices.map((t) => `${t.key}:${t.archived}`).join(",")} agencyId={agencyId} types={choices} customised={funnels.customised} />
        </CardBody>
      </Card>
    </>
  );
}
