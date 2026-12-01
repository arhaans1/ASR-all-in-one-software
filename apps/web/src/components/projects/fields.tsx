import { FUNNEL_TYPES, PROJECT_STATUSES, templateTaskCount } from "@asr/core/project-templates";
import { Field, SelectField } from "@/components/ui";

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
export function ProjectFields({ operators, defaults = {}, withTemplate }: { operators: { userId: string; name: string | null; email: string | null }[]; defaults?: Defaults; withTemplate?: boolean }) {
  return (
    <div className="space-y-4">
      <Field label="Project name" name="name" required autoFocus defaultValue={defaults.name} placeholder="e.g. Webinar funnel launch" />
      {withTemplate ? (
        <SelectField label="Start from" name="template" defaultValue="CAM">
          {FUNNEL_TYPES.map((f) => (
            <option key={f.value} value={f.value}>
              {f.longName} ({templateTaskCount(f.value)} tasks)
            </option>
          ))}
          <option value="">Empty board</option>
        </SelectField>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Status" name="status" defaultValue={defaults.status ?? "onboarding"}>
          {PROJECT_STATUSES.map((s) => (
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
        <Field label="Start Here video" name="startVideoUrl" type="url" defaultValue={defaults.startVideoUrl ?? ""} placeholder="YouTube, Loom, Drive…" />
        <Field label="Onboarding worksheet" name="worksheetUrl" type="url" defaultValue={defaults.worksheetUrl ?? ""} placeholder="Google Doc or form" />
      </div>
    </div>
  );
}
