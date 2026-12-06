import type { ProjectInput } from "@asr/core";
import { formText } from "@/lib/actions";

/** The project details from the "New project" / "Edit project" forms (components/projects/fields.tsx). */
export function projectDetails(form: FormData): ProjectInput {
  return {
    name: formText(form, "name"),
    status: formText(form, "status") || "onboarding",
    operatorId: formText(form, "operatorId") || null,
    driveFolderUrl: formText(form, "driveFolderUrl"),
    assetsFolderUrl: formText(form, "assetsFolderUrl"),
    startVideoUrl: formText(form, "startVideoUrl"),
    worksheetUrl: formText(form, "worksheetUrl"),
  };
}
