import { PROJECT_STATUSES, type FunnelTypeChoice } from "@asr/core/project-templates";
import { MediaUrlInput } from "@/components/library-picker";
import { Field, Label, SelectField } from "@/components/ui";

type Defaults = {
  name?: string;
  status?: string;
  operatorId?: string | null;
  driveFolderUrl?: string | null;
  assetsFolderUrl?: string | null;
  startVideoUrl?: string | null;
  worksheetUrl?: string | null;
};

/** Project details shared by the "New project" and "Edit project" forms. */
export function ProjectFields({ operators, defaults = {}, templates, canArchive = false }: { operators: { userId: string; name: string | null; email: string | null }[]; defaults?: Defaults; templates?: FunnelTypeChoice[]; /** The agency owner: Archived is on the status list. */ canArchive?: boolean }) {
  return (
    <div className="space-y-4">
      <Field label="Project name" name="name" required autoFocus defaultValue={defaults.name} placeholder="e.g. Free Webinar Funnel" />
      {templates ? (
        <SelectField label="Start from" name="template" defaultValue={templates.some((t) => t.key === "cam") ? "cam" : (templates[0]?.key ?? "")}>
          {templates
            .filter((t) => !t.archived)
            .map((f) => (
              <option key={f.key} value={f.key}>
                {f.projectName} ({f.taskCount} tasks)
              </option>
            ))}
          <option value="">Empty board</option>
        </SelectField>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Status" name="status" defaultValue={defaults.status ?? "onboarding"}>
          {PROJECT_STATUSES.filter((s) => canArchive || s.value !== "archived").map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </SelectField>
        <SelectField label="Project manager" name="operatorId" defaultValue={defaults.operatorId ?? ""}>
          <option value="">Nobody yet</option>
          {operators.map((o) => (
            <option key={o.userId} value={o.userId}>
              {o.name || o.email || "Team member"}
            </option>
          ))}
        </SelectField>
      </div>
      <p className="text-sm font-medium text-ink">Links the client sees</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Drive folder" name="driveFolderUrl" type="url" defaultValue={defaults.driveFolderUrl ?? ""} placeholder="https://drive.google.com/…" />
        <Field label="Assets folder" name="assetsFolderUrl" type="url" defaultValue={defaults.assetsFolderUrl ?? ""} placeholder="Logo, photos, testimonials" />
        <div>
          <Label htmlFor="project-start-video">Start Here video</Label>
          <MediaUrlInput kind="video" id="project-start-video" name="startVideoUrl" defaultValue={defaults.startVideoUrl ?? ""} placeholder="YouTube, Loom, Drive…" pickerLabel="Library" />
        </div>
        <Field label="Onboarding worksheet" name="worksheetUrl" type="url" defaultValue={defaults.worksheetUrl ?? ""} placeholder="Google Doc or form" />
      </div>
    </div>
  );
}
