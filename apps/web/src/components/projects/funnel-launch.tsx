import type { FunnelTypeChoice } from "@asr/core/project-templates";
import { Rocket } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Checkbox, SelectField } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;


/** The live types, plus the current one if the agency has archived it since (so the picker still shows it). */
export const funnelChoices = (types: FunnelTypeChoice[], current: string | null) => types.filter((t) => !t.archived || t.key === current);

/**
 * The client's funnel type and, before there's a project, "Launch project" (docs/ONBOARDING-REVAMP.md): the project is
 * named after the type and gets its tasks. With a project, changing the type can rebuild its board.
 */
export function FunnelLaunchCard({ types, funnelType, hasProject, onSave, onLaunch }: { types: FunnelTypeChoice[]; funnelType: string | null; hasProject: boolean; onSave: Action; onLaunch?: Action }) {
  const current = types.find((t) => t.key === funnelType) ?? null;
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
            {funnelChoices(types, funnelType).map((f) => (
              <option key={f.key} value={f.key}>
                {f.name} ({f.taskCount} tasks){f.archived ? " (archived)" : ""}
              </option>
            ))}
          </SelectField>
          {hasProject ? <Checkbox name="rebuild" label="Also rebuild the project's tasks (replaces every phase except Client Onboarding)" /> : null}
          <SubmitButton variant="secondary">Save</SubmitButton>
        </ActionForm>
        {!hasProject && onLaunch ? (
          current ? (
            <ActionForm action={onLaunch}>
              <SubmitButton>
                <Rocket className="size-4" /> Launch {current.projectName}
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
