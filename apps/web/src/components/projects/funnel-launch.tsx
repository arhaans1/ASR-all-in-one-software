import { FUNNEL_TYPES, funnelProjectName, templateTaskCount, type FunnelType } from "@asr/core/project-templates";
import { Rocket } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Checkbox, SelectField } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The client's funnel type and, before there's a project, "Launch project" (docs/ONBOARDING-REVAMP.md): the project is
 * named after the type and gets its tasks. With a project, changing the type can rebuild its board.
 */
export function FunnelLaunchCard({ funnelType, hasProject, onSave, onLaunch }: { funnelType: FunnelType | null; hasProject: boolean; onSave: Action; onLaunch?: Action }) {
  return (
    <Card data-testid="funnel-launch">
      <CardHeader
        title={hasProject ? "Funnel type" : "Launch the project"}
        description={hasProject ? "Change it if the plan changes." : "Pick the funnel you're building for this client, then launch the project with that funnel's tasks."}
      />
      <CardBody className="space-y-4">
        <ActionForm action={onSave} className="flex flex-wrap items-end gap-3" successMessage="Funnel type saved.">
          <SelectField label="Funnel type" name="funnelType" defaultValue={funnelType ?? ""} className="min-w-56 flex-1">
            <option value="">Not decided yet</option>
            {FUNNEL_TYPES.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label} ({templateTaskCount(f.value)} tasks)
              </option>
            ))}
          </SelectField>
          {hasProject ? <Checkbox name="rebuild" label="Also rebuild the project's tasks (replaces every phase except Client Onboarding)" /> : null}
          <SubmitButton variant="secondary">Save</SubmitButton>
        </ActionForm>
        {!hasProject && onLaunch ? (
          funnelType ? (
            <ActionForm action={onLaunch}>
              <SubmitButton>
                <Rocket className="size-4" /> Launch {funnelProjectName(funnelType)}
              </SubmitButton>
            </ActionForm>
          ) : (
            <p className="text-sm text-muted">Pick a funnel type to launch the project.</p>
          )
        ) : null}
      </CardBody>
    </Card>
  );
}
