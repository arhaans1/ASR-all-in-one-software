import { canManage, listWorkflows, TRIGGER_TYPES, WORKFLOW_RECIPES, type TriggerType } from "@asr/core";
import { TONE, triggerMeta } from "./[workflowId]/step-catalog";
import { Folder, Workflow } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Field, PageHeader, SelectField, Label, Textarea, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { buildWorkflowWithAiAction, createWorkflowAction, moveWorkflowFolderAction } from "./actions";

export const metadata = { title: "Automations" };
const STATUS = { active: ["success", "On"], paused: ["warning", "Paused"], draft: ["neutral", "Draft"] } as const;

const NO_FOLDER = "none";

export default async function AutomationsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ created?: string; folder?: string }> }) {
  const { subAccountId } = await params;
  const { created, folder: picked = "" } = await searchParams;
  const workflows = startLoading(asUser((tx) => listWorkflows(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "automations");
  const all = await workflows();
  const manage = canManage(ctx.level);
  const folders = [...new Set(all.map((w) => w.folder).filter((f): f is string => !!f))].sort((a, b) => a.localeCompare(b));
  const current = picked === NO_FOLDER || folders.includes(picked) ? picked : "";
  const list = current === "" ? all : all.filter((w) => (current === NO_FOLDER ? !w.folder : w.folder === current));
  const folderList = folders.length ? (
    <datalist id="workflow-folders">
      {folders.map((f) => (
        <option key={f} value={f} />
      ))}
    </datalist>
  ) : null;
  const folderHint = "Group automations, e.g. “Webinar” or “Onboarding”. Leave empty for none.";
  const buildWithAi = manage ? (
    <FormDialog trigger="Build with AI" triggerVariant="secondary" title="Build an automation with AI" description="Describe what should start it and what should happen. Your AI writes it as a draft; nothing runs until you turn it on." action={buildWorkflowWithAiAction.bind(null, subAccountId)} submitLabel="Build it">
      <div>
        <Label htmlFor="ai-description">What should it do?</Label>
        <Textarea
          id="ai-description"
          name="description"
          required
          minLength={10}
          maxLength={2000}
          rows={5}
          autoFocus
          placeholder="e.g. When someone fills in the free consultation form, send a WhatsApp welcome straight away, an email the next day with what to expect, and if they haven't booked after 3 days, create a task to call them."
        />
      </div>
      <Field label="Folder" name="folder" maxLength={40} list={folderList ? "workflow-folders" : undefined} defaultValue={current === NO_FOLDER ? "" : current} hint={folderHint} />
      <p className="text-xs text-muted">Uses your AI key (Pages → AI settings) and counts as one AI request, or two if the first answer needs fixing.</p>
    </FormDialog>
  ) : null;
  const create = manage ? (
    <FormDialog trigger="New workflow" title="New workflow" description="Pick a trigger and add steps on the next screen." action={createWorkflowAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. New lead follow-up" />
      <Field label="Folder" name="folder" maxLength={40} list={folderList ? "workflow-folders" : undefined} defaultValue={current === NO_FOLDER ? "" : current} hint={folderHint} />
      <SelectField label="Start from" name="recipe" defaultValue="">
        <option value="">A blank workflow</option>
        {WORKFLOW_RECIPES.map((r) => (
          <option key={r.key} value={r.key}>
            Recipe: {r.name}
          </option>
        ))}
      </SelectField>
      <details className="text-xs text-muted" data-workflow-recipes>
        <summary className="cursor-pointer">What the recipes do</summary>
        <ul className="mt-1 list-disc space-y-1 pl-4">
          {WORKFLOW_RECIPES.map((r) => (
            <li key={r.key}>
              <span className="font-medium text-ink">{r.name}</span>: {r.description}
            </li>
          ))}
        </ul>
        <p className="mt-1">A recipe fills in the trigger, steps and when to stop. Change anything, then turn it on.</p>
      </details>
    </FormDialog>
  ) : null;
  const chip = (value: string, label: string, count: number) => (
    <Link
      key={value || "all"}
      href={`/s/${subAccountId}/automations${value ? `?folder=${encodeURIComponent(value)}` : ""}`}
      aria-current={current === value ? "page" : undefined}
      className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm ${current === value ? "border-brand bg-brand/10 font-medium text-ink" : "border-line text-muted hover:bg-surface-muted"}`}
    >
      {value && value !== NO_FOLDER ? <Folder className="size-3.5" aria-hidden /> : null}
      {label} <span className="text-xs text-muted">{count}</span>
    </Link>
  );
  return (
    <>
      <PageHeader
        title="Automations"
        description="Follow up automatically: when something happens, send messages, wait, tag and create deals."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`/s/${subAccountId}/automations/links`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium text-ink hover:bg-surface-muted">
              Trigger links
            </Link>
            <Link href={`/s/${subAccountId}/automations/lead-scoring`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium text-ink hover:bg-surface-muted">
              Lead scoring
            </Link>
            {buildWithAi}
            {create}
          </div>
        }
      />
      {created === "nurture" ? (
        <p className="mb-4 rounded-lg bg-success/10 px-3 py-2 text-sm text-ink">
          Draft automations created from the nurture sequences. They&apos;re off: open each one, check the trigger and messages, fill in the link custom values, then turn it on.
        </p>
      ) : null}
      {folderList}
      {folders.length ? (
        <nav aria-label="Folders" className="mb-4 flex flex-wrap gap-2">
          {chip("", "All", all.length)}
          {folders.map((f) => chip(f, f, all.filter((w) => w.folder === f).length))}
          {all.some((w) => !w.folder) ? chip(NO_FOLDER, "No folder", all.filter((w) => !w.folder).length) : null}
        </nav>
      ) : null}
      {all.length === 0 ? (
        <EmptyState icon={Workflow} title="No automations yet" action={create}>
          For example: when the consultation form is submitted, send a thank-you email, wait a day, then a WhatsApp reminder.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Workflow</th>
                <th className={table.th}>Trigger</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>In progress</th>
                <th className={table.th}>Completed</th>
                {manage ? <th className={table.th}><span className="sr-only">Folder</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {list.length === 0 ? (
                <tr>
                  <td colSpan={manage ? 6 : 5} className={`${table.td} text-muted`}>No automations in this folder.</td>
                </tr>
              ) : null}
              {list.map((w) => {
                const [tone, label] = STATUS[w.status as "draft"] ?? STATUS.draft;
                return (
                  <tr key={w.id} className={table.row}>
                    <td className={table.td}>
                      <Link href={`/s/${subAccountId}/automations/${w.id}`} className="font-medium text-ink hover:underline">{w.name}</Link>
                      {w.folder && current === "" ? (
                        <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted">
                          <Folder className="size-3" aria-hidden /> {w.folder}
                        </span>
                      ) : null}
                    </td>
                    <td className={`${table.td} text-muted`}>
                      <TriggerCell type={(w.trigger as { type: TriggerType }).type} />
                    </td>
                    <td className={table.td}><Badge tone={tone}>{label}</Badge></td>
                    <td className={table.td}>{w.active}</td>
                    <td className={table.td}>{w.completed}</td>
                    {manage ? (
                      <td className={`${table.td} text-right`}>
                        <FormDialog
                          trigger="Move"
                          triggerVariant="ghost"
                          triggerSize="sm"
                          plusIcon={false}
                          triggerLabel={`Move ${w.name} to a folder`}
                          title="Move to folder"
                          description={w.name}
                          action={moveWorkflowFolderAction.bind(null, subAccountId, w.id)}
                          submitLabel="Move"
                          successMessage="Moved."
                        >
                          <Field label="Folder" name="folder" id={`folder-${w.id}`} maxLength={40} autoFocus list={folderList ? "workflow-folders" : undefined} defaultValue={w.folder ?? ""} hint={folderHint} />
                        </FormDialog>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** The trigger with its category icon; the full wording on hover. */
function TriggerCell({ type }: { type: TriggerType }) {
  const label = TRIGGER_TYPES[type];
  if (!label) return <>—</>;
  const m = triggerMeta(type);
  const Icon = m.icon;
  return (
    <span className="inline-flex max-w-72 items-center gap-2" title={label}>
      <span className={`flex size-6 shrink-0 items-center justify-center rounded-md ${TONE[m.tone]}`} aria-hidden>
        <Icon className="size-3.5" />
      </span>
      <span className="truncate">{label.replace(/\s*\(.*\)\s*$/, "")}</span>
    </span>
  );
}
