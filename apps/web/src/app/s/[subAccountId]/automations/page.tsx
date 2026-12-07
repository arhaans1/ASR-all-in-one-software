import { canManage, listWorkflows, TRIGGER_TYPES, type TriggerType } from "@asr/core";
import { Folder, FolderInput, Pencil, Search, Workflow } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, EmptyState, Field, Input, PageHeader, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { createWorkflowAction, moveWorkflowsAction, renameFolderAction } from "./actions";

export const metadata = { title: "Automations" };
const STATUS = { active: ["success", "On"], paused: ["warning", "Paused"], draft: ["neutral", "Draft"] } as const;
const STATUS_FILTERS = [["", "Any status"], ["active", "On"], ["paused", "Paused"], ["draft", "Draft"]] as const;
/** `?folder=` value for automations with no folder. */
const NO_FOLDER = "-";

type SP = { created?: string; folder?: string; status?: string; q?: string };

export default async function AutomationsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<SP> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const workflows = startLoading(asUser((tx) => listWorkflows(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "automations");
  const all = await workflows();
  const manager = canManage(ctx.level);
  const base = `/s/${subAccountId}/automations`;

  // docs/AUTOMATIONS-MCP.md "Folders": folder chips, a status filter and a name search, all in the address.
  const folders = [...new Set(all.map((w) => w.folder).filter((f): f is string => !!f))].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  const folder = sp.folder === NO_FOLDER ? NO_FOLDER : sp.folder && folders.includes(sp.folder) ? sp.folder : "";
  const status = STATUS_FILTERS.some(([v]) => v && v === sp.status) ? sp.status! : "";
  const q = (sp.q ?? "").trim();
  const list = all.filter(
    (w) =>
      (!folder || (folder === NO_FOLDER ? !w.folder : w.folder === folder)) &&
      (!status || w.status === status) &&
      (!q || w.name.toLowerCase().includes(q.toLowerCase())),
  );
  const href = (next: Partial<SP>) => {
    const p = new URLSearchParams();
    const v = { folder, status, q, ...next };
    if (v.folder) p.set("folder", v.folder);
    if (v.status) p.set("status", v.status);
    if (v.q) p.set("q", v.q);
    const s = p.toString();
    return s ? `${base}?${s}` : base;
  };
  const count = (f: string) => all.filter((w) => (f === NO_FOLDER ? !w.folder : w.folder === f)).length;
  const folderList = (
    <datalist id="workflow-folders">
      {folders.map((f) => (
        <option key={f} value={f} />
      ))}
    </datalist>
  );

  const create = manager ? (
    <FormDialog trigger="New workflow" title="New workflow" description="Pick a trigger and add steps on the next screen." action={createWorkflowAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. New lead follow-up" />
      <Field label="Folder" name="folder" hint="optional" list="workflow-folders" maxLength={60} defaultValue={folder && folder !== NO_FOLDER ? folder : ""} placeholder="e.g. Webinar funnel" />
      {folderList}
    </FormDialog>
  ) : null;
  const chip = (active: boolean) =>
    cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm", active ? "border-brand bg-brand/10 font-medium text-ink" : "border-line text-muted hover:bg-surface-muted");

  return (
    <>
      <PageHeader
        title="Automations"
        description="Follow up automatically: when something happens, send messages, wait, tag and create deals."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`${base}/links`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium text-ink hover:bg-surface-muted">
              Trigger links
            </Link>
            {create}
          </div>
        }
      />
      {sp.created === "nurture" ? (
        <p className="mb-4 rounded-lg bg-success/10 px-3 py-2 text-sm text-ink">
          Draft automations created from the nurture sequences. They&apos;re off: open each one, check the trigger and messages, fill in the link custom values, then turn it on.
        </p>
      ) : null}
      {all.length === 0 ? (
        <EmptyState icon={Workflow} title="No automations yet" action={create}>
          For example: when the consultation form is submitted, send a thank-you email, wait a day, then a WhatsApp reminder.
        </EmptyState>
      ) : (
        <>
          {folders.length ? (
            <nav className="mb-3 flex flex-wrap items-center gap-2" aria-label="Folders" data-workflow-folders="">
              <Link href={href({ folder: "" })} className={chip(!folder)}>
                All <span className="tabular-nums text-muted">{all.length}</span>
              </Link>
              {folders.map((f) => (
                <Link key={f} href={href({ folder: f })} className={chip(folder === f)}>
                  <Folder className="size-3.5" /> {f} <span className="tabular-nums text-muted">{count(f)}</span>
                </Link>
              ))}
              {count(NO_FOLDER) ? (
                <Link href={href({ folder: NO_FOLDER })} className={chip(folder === NO_FOLDER)}>
                  No folder <span className="tabular-nums text-muted">{count(NO_FOLDER)}</span>
                </Link>
              ) : null}
              {manager && folder && folder !== NO_FOLDER ? (
                <FormDialog
                  trigger={
                    <>
                      <Pencil /> Rename folder
                    </>
                  }
                  triggerVariant="ghost"
                  triggerSize="sm"
                  plusIcon={false}
                  title={`Rename “${folder}”`}
                  description="Its automations move with it. Use another folder's name to merge the two, or clear the name to remove the folder (the automations stay, with no folder)."
                  action={renameFolderAction.bind(null, subAccountId, folder)}
                  submitLabel="Save"
                >
                  <Field label="Folder name" name="folder" defaultValue={folder} maxLength={60} list="workflow-folders" autoFocus />
                  {folderList}
                </FormDialog>
              ) : null}
            </nav>
          ) : null}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <form className="w-full max-w-xs" role="search">
              {folder ? <input type="hidden" name="folder" value={folder} /> : null}
              {status ? <input type="hidden" name="status" value={status} /> : null}
              <Input name="q" defaultValue={q} placeholder="Search automations" aria-label="Search automations" />
            </form>
            <div className="flex flex-wrap gap-1.5" data-workflow-status="">
              {STATUS_FILTERS.map(([v, label]) => (
                <Link key={v || "any"} href={href({ status: v })} className={chip(status === v)}>
                  {label}
                </Link>
              ))}
            </div>
          </div>
          {list.length === 0 ? (
            <EmptyState icon={Search} title="No automations match" action={<ButtonLink href={base} variant="secondary">Show all</ButtonLink>}>
              Try another name, status or folder.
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
                    {manager ? <th className={table.th}><span className="sr-only">Folder</span></th> : null}
                  </tr>
                </thead>
                <tbody>
                  {list.map((w) => {
                    const [tone, label] = STATUS[w.status as "draft"] ?? STATUS.draft;
                    return (
                      <tr key={w.id} className={table.row} data-workflow={w.name}>
                        <td className={table.td}>
                          <Link href={`${base}/${w.id}`} className="font-medium text-ink hover:underline">{w.name}</Link>
                          {w.folder && !folder ? (
                            <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted">
                              <Folder className="size-3" /> {w.folder}
                            </span>
                          ) : null}
                        </td>
                        <td className={`${table.td} text-muted`}>{TRIGGER_TYPES[(w.trigger as { type: TriggerType }).type] ?? "—"}</td>
                        <td className={table.td}><Badge tone={tone}>{label}</Badge></td>
                        <td className={table.td}>{w.active}</td>
                        <td className={table.td}>{w.completed}</td>
                        {manager ? (
                          <td className={`${table.td} w-10 text-right`}>
                            <FormDialog
                              trigger={<FolderInput />}
                              triggerLabel={`Move ${w.name} to a folder`}
                              triggerVariant="ghost"
                              triggerSize="sm"
                              plusIcon={false}
                              title={`Move “${w.name}”`}
                              description="Type a new folder name or pick one. Clear it to take the automation out of its folder."
                              action={moveWorkflowsAction.bind(null, subAccountId, [w.id])}
                              submitLabel="Move"
                            >
                              <Field label="Folder" name="folder" defaultValue={w.folder ?? ""} maxLength={60} list="workflow-folders" autoFocus />
                              {folderList}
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
      )}
    </>
  );
}
