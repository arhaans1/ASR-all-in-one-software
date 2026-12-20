import { canManage, listChannels, listTemplateFolders, listTemplates, TEMPLATE_STATUS_LABEL, workflowFolderLabel, type TemplateRow } from "@asr/core";
import { ArrowLeft, MessageSquareText, Plus, RefreshCw } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FolderBrowser } from "@/components/folder-browser";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, EmptyState, Field, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import {
  createTemplateFolderAction,
  deleteTemplateFolderAction,
  moveTemplateFolderAction,
  moveTemplatesAction,
  refreshTemplatesAction,
  renameTemplateFolderAction,
} from "./actions";
import { TemplateFilters } from "./filters";
import { STATUS_TONE } from "./status";

export const metadata = { title: "WhatsApp templates" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CATEGORIES = ["MARKETING", "UTILITY", "AUTHENTICATION"];

/** Does a template match the search (name, words with spaces for underscores, or the message)? */
function matches(t: TemplateRow, q: string) {
  const needle = q.toLowerCase();
  return t.name.includes(needle) || t.name.replace(/_/g, " ").includes(needle) || t.body.toLowerCase().includes(needle);
}

export default async function TemplatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ folder?: string; q?: string; status?: string; category?: string }>;
}) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const loaded = startLoading(
    asUser(async (tx) => ({
      all: await listTemplates(tx, subAccountId),
      folders: await listTemplateFolders(tx, subAccountId),
      wa: (await listChannels(tx, subAccountId)).find((c) => c.kind === "whatsapp") ?? null,
    })),
  );
  const ctx = await requireModule(subAccountId, "conversations");
  const { all, folders, wa } = await loaded();
  const admin = canManage(ctx.level);
  const base = `/s/${subAccountId}/conversations/templates`;
  const ready = !!wa && !!(wa.settings as { wabaId?: string }).wabaId;

  const current = (UUID.test(sp.folder ?? "") ? folders.find((f) => f.id === sp.folder) : undefined)?.id ?? null;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const status = sp.status && sp.status in TEMPLATE_STATUS_LABEL ? sp.status : "";
  const category = sp.category && CATEGORIES.includes(sp.category) ? sp.category : "";
  // A search or a filter looks through every folder; otherwise the list is what's in the folder being shown.
  const filtering = !!(q || status || category);
  const list = filtering
    ? all.filter((t) => (!q || matches(t, q)) && (!status || t.status === status) && (!category || t.category === category))
    : all.filter((t) => (t.folderId ?? null) === current);
  const here = current ? workflowFolderLabel(folders, current) : "";

  const newFolder = admin ? (
    <FormDialog
      trigger="New folder"
      triggerVariant="secondary"
      triggerSize="sm"
      title="New folder"
      description={current ? `Inside ${here}.` : "Group templates, e.g. “Offers” or “Reminders”. Folders can hold folders. They only organise this page; nothing changes at Meta."}
      action={createTemplateFolderAction.bind(null, subAccountId, current)}
      submitLabel="Create"
      successMessage="Folder created."
    >
      <Field label="Folder name" name="name" required autoFocus maxLength={40} placeholder="e.g. Offers" />
    </FormDialog>
  ) : null;
  const actions = admin ? (
    <div className="flex flex-wrap gap-2">
      {ready ? (
        <ActionForm action={refreshTemplatesAction.bind(null, subAccountId)}>
          <SubmitButton variant="secondary" size="sm">
            <RefreshCw /> Refresh from Meta
          </SubmitButton>
        </ActionForm>
      ) : null}
      {newFolder}
      <ButtonLink href={current ? `${base}/new?folder=${current}` : `${base}/new`} size="sm">
        <Plus /> New template
      </ButtonLink>
    </div>
  ) : null;
  return (
    <>
      <Link href={`/s/${subAccountId}/conversations/channels?tab=whatsapp`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Channels
      </Link>
      <PageHeader
        title="WhatsApp templates"
        description="Pre-approved messages for the official WhatsApp API. They're the only way to message someone who hasn't written to you in the last 24 hours. Meta reviews each one, usually within minutes."
        actions={actions}
      />
      {!wa ? (
        <p className="mb-4 rounded-lg bg-warning/10 p-3 text-sm text-warning">Connect the WhatsApp API under Channels first.</p>
      ) : !ready ? (
        <p className="mb-4 rounded-lg bg-warning/10 p-3 text-sm text-warning">Add your WhatsApp Business Account ID under Channels → WhatsApp to submit and refresh templates. You can write drafts now.</p>
      ) : null}
      {all.length === 0 && folders.length === 0 ? (
        <EmptyState icon={MessageSquareText} title="No templates yet" action={actions}>
          For example a thank-you after an enquiry, an appointment reminder, or an offer. Already have approved templates in WhatsApp Manager? Click Refresh from Meta.
        </EmptyState>
      ) : (
        <>
          <TemplateFilters base={base} q={q} status={status} category={category} />
          <FolderBrowser
            subAccountId={subAccountId}
            base={base}
            noun={{ one: "template", many: "templates" }}
            columns={[{ label: "Language" }, { label: "Category" }, { label: "Status" }, { label: "Message", className: "max-w-md truncate text-muted" }]}
            actions={{ moveItems: moveTemplatesAction, moveFolder: moveTemplateFolderAction, renameFolder: renameTemplateFolderAction, deleteFolder: deleteTemplateFolderAction }}
            manage={admin}
            current={filtering ? null : current}
            searching={filtering}
            folders={folders}
            emptyFolder="This folder is empty. Create a template or a folder here, or drag templates onto it."
            deleteNote="No templates are deleted, and nothing changes at Meta."
            rows={list.map((t) => ({
              id: t.id,
              name: t.name,
              folderId: t.folderId,
              href: `${base}/${t.id}`,
              where: filtering && t.folderId ? workflowFolderLabel(folders, t.folderId) : undefined,
              cells: [
                t.language,
                t.category.toLowerCase(),
                <span key="s">
                  <Badge tone={STATUS_TONE[t.status] ?? "neutral"}>{TEMPLATE_STATUS_LABEL[t.status] ?? t.status}</Badge>
                  {t.status === "rejected" && t.rejectionReason ? <span className="mt-1 block text-xs text-danger">{t.rejectionReason.replace(/_/g, " ").toLowerCase()}</span> : null}
                </span>,
                <span key="m" title={t.body}>
                  {t.body}
                </span>,
              ],
            }))}
          />
        </>
      )}
    </>
  );
}
