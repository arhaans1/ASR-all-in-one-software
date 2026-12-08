import { KB_AUDIENCE_LABELS, KB_AUDIENCES, type KbArticle } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Checkbox, Field, Label, SelectField, Textarea } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

/** The article fields (new and edit). The body is Markdown: headings, lists, tables, links to /help/<slug>. */
export function ArticleForm({ action, article, submit }: { action: (s: ActionState, f: FormData) => Promise<ActionState>; article?: KbArticle; submit: string }) {
  return (
    <ActionForm action={action} className="space-y-4" successMessage={article ? "Saved" : undefined}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" name="title" required maxLength={200} defaultValue={article?.title} />
        <Field label="Address" name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" hint="Opens at /help/<address>" defaultValue={article?.slug} />
      </div>
      <Field label="Summary" name="summary" maxLength={500} hint="One or two sentences, shown in lists and search" defaultValue={article?.summary} />
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField label="For" name="audience" defaultValue={article?.audience ?? "account"}>
          {KB_AUDIENCES.map((a) => (
            <option key={a} value={a}>
              {KB_AUDIENCE_LABELS[a]}
            </option>
          ))}
        </SelectField>
        <Field label="Area" name="area" maxLength={40} pattern="[a-z_]{1,40}" hint="e.g. contacts" defaultValue={article?.area ?? "general"} />
        <Field label="Order" name="position" type="number" min={0} max={100000} defaultValue={article?.position ?? 1000} />
      </div>
      <div>
        <Label htmlFor="f-body" hint="Markdown">
          Article
        </Label>
        <Textarea id="f-body" name="body" rows={24} className="font-mono text-sm" defaultValue={article?.bodyMd} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Checkbox name="published" label="Published (people can read it)" defaultChecked={article?.published ?? false} />
        <SubmitButton>{submit}</SubmitButton>
      </div>
    </ActionForm>
  );
}
