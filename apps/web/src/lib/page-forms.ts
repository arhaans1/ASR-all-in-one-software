import "server-only";
import { getPublicForm, type PageContent, type PublicForm } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { PublicFormData } from "@/components/forms/public-form";

/** Loads the forms a page shows, keeping only forms that belong to the page's client account. */
export async function loadPageForms(subAccountId: string, content: PageContent, extraIds: string[] = []): Promise<Record<string, PublicFormData>> {
  const ids = new Set([...extraIds, ...content.sections.flatMap((s) => (s.type === "form" && s.formId ? [s.formId] : []))]);
  if (ids.size === 0) return {};
  const forms = await withAnon(getDatabase(), (tx) => Promise.all([...ids].map((id) => getPublicForm(tx, id))));
  return Object.fromEntries(
    forms.filter((f): f is PublicForm => f !== null && f.subAccountId === subAccountId).map((f) => [f.id, toClient(f)]),
  );
}

function toClient(f: PublicForm): PublicFormData {
  return { id: f.id, fields: f.fields, settings: f.settings, customDefs: f.customDefs, status: f.status };
}
