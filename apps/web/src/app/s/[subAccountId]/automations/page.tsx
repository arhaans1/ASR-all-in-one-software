import { listWorkflowFolders, listWorkflows, TRIGGER_TYPES, WORKFLOW_RECIPES, workflowFolderLabel, type TriggerType } from "@asr/core";
import { TONE, triggerMeta } from "./[workflowId]/step-catalog";
import { Search, Workflow } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Field, Input, PageHeader, SelectField, Label, Textarea } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { automationAccess } from "@/lib/automation-access";
import { buildWorkflowWithAiAction, createWorkflowAction, createWorkflowFolderAction, deleteWorkflowFolderAction, moveWorkflowFolderAction, moveWorkflowsAction, renameWorkflowFolderAction } from "./actions";
import { AutomationsMore } from "./more-menu";
import { WorkflowList } from "./workflow-list";

export const metadata = { title: "Automations" };
const STATUS = { active: ["success", "On"], paused: ["warning", "Paused"], draft: ["neutral", "Draft"] } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AutomationsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ created?: string; folder?: string; q?: string }> }) {
  const { subAccountId } = await params;
  const { created, folder: picked = "", q: rawQ = "" } = await searchParams;
  const loaded = startLoading(asUser((tx) => Promise.all([listWorkflows(tx, subAccountId), listWorkflowFolders(tx, subAccountId)])));
  const ctx = await requireModule(subAccountId, "automations");
  const [all, folders] = await loaded();
  const { manage, delete: canDelete } = automationAccess(ctx);
  // ?folder=<id>; an older link's ?folder=<name> opens the top-level folder of that name.
  const current =
    (UUID.test(picked) ? folders.find((f) => f.id === picked) : folders.find((f) => !f.parentId && f.name.toLowerCase() === picked.trim().toLowerCase()))?.id ?? null;
  const q = rawQ.trim().slice(0, 100);
  const here = current ? workflowFolderLabel(folders, current) : "";
  const list = q ? all.filter((w) => w.name.toLowerCase().includes(q.toLowerCase())) : all.filter((w) => (w.folderId ?? null) === current);
  const inFolder = current ? (
    <p className="text-xs text-muted">
      It goes in <span className="font-medium text-ink">{here}</span>.
    </p>
  ) : null;
  const folderField = current ? <input type="hidden" name="folderId" value={current} /> : null;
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
      {folderField}
      {inFolder}
      <p className="text-xs text-muted">Uses your AI connection (Settings → AI) and counts as one AI request, or two if the first answer needs fixing.</p>
    </FormDialog>
  ) : null;
  const create = manage ? (
    <FormDialog trigger="New workflow" title="New workflow" description="Pick a trigger and add steps on the next screen." action={createWorkflowAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. New lead follow-up" />
      {folderField}
      {inFolder}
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
  const more = (
    <AutomationsMore
      base={`/s/${subAccountId}/automations`}
      folder={
        manage
          ? {
              description: current ? `Inside ${here}.` : "Group workflows, e.g. “Webinar” or “Onboarding”. Folders can hold folders.",
              action: createWorkflowFolderAction.bind(null, subAccountId, current),
              field: <Field label="Folder name" name="name" required autoFocus maxLength={40} placeholder="e.g. Onboarding" />,
            }
          : null
      }
    />
  );
  return (
    <>
      <PageHeader
        title="Automations"
        description="Follow up automatically: when something happens, send messages, wait, tag and create deals."
        actions={
          <div className="flex flex-wrap gap-2">
            {more}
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
      {all.length === 0 && folders.length === 0 ? (
        <EmptyState icon={Workflow} title="No automations yet" action={create}>
          For example: when the consultation form is submitted, send a thank-you email, wait a day, then a WhatsApp reminder.
        </EmptyState>
      ) : (
        <>
          <form role="search" action={`/s/${subAccountId}/automations`} className="relative mb-3 max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input type="search" name="q" defaultValue={q} placeholder="Search all workflows" aria-label="Search all workflows" className="pl-8" />
          </form>
          <WorkflowList
            subAccountId={subAccountId}
            canDelete={canDelete}
            states={Object.fromEntries(list.map((w) => [w.id, { status: w.status }]))}
            base={`/s/${subAccountId}/automations`}
            noun={{ one: "workflow", many: "workflows" }}
            columns={[{ label: "Trigger", className: "text-muted" }, { label: "Status" }, { label: "In progress" }, { label: "Completed" }]}
            actions={{ moveItems: moveWorkflowsAction, moveFolder: moveWorkflowFolderAction, renameFolder: renameWorkflowFolderAction, deleteFolder: deleteWorkflowFolderAction }}
            manage={manage}
            current={q ? null : current}
            searching={!!q}
            folders={folders}
            rows={list.map((w) => {
              const [tone, label] = STATUS[w.status as "draft"] ?? STATUS.draft;
              return {
                id: w.id,
                name: w.name,
                folderId: w.folderId,
                href: `/s/${subAccountId}/automations/${w.id}`,
                where: q && w.folderId ? workflowFolderLabel(folders, w.folderId) : undefined,
                cells: [<TriggerCell key="t" type={(w.trigger as { type: TriggerType }).type} />, <Badge key="s" tone={tone}>{label}</Badge>, w.active, w.completed],
              };
            })}
          />
        </>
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
