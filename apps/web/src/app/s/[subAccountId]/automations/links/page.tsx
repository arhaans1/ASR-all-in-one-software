import { canManage, listTriggerLinks } from "@asr/core";
import { ArrowLeft, Link2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { EmptyState, Field, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createTriggerLinkAction, deleteTriggerLinkAction } from "./actions";

export const metadata = { title: "Trigger links" };

/** Tracked links for messages: a click is recorded and can start an automation. */
export default async function TriggerLinksPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "automations");
  const links = await asUser((tx) => listTriggerLinks(tx, subAccountId));
  const create = canManage(ctx.level) ? (
    <FormDialog trigger="New trigger link" title="New trigger link" description="Where the link goes. Then put its merge tag in an email or WhatsApp message." action={createTriggerLinkAction.bind(null, subAccountId)} submitLabel="Create" keepOpenOnSuccess>
      <Field label="Name" name="name" required autoFocus placeholder="e.g. Book a call page" />
      <Field label="Goes to" name="destinationUrl" required type="url" placeholder="https://…" />
      <Field label="Merge tag name" hint="optional, from the name if empty" name="slug" placeholder="book-a-call" pattern="[a-z0-9][a-z0-9\-]{0,48}" title="Lowercase letters, numbers and dashes" />
    </FormDialog>
  ) : null;
  return (
    <>
      <Link href={`/s/${subAccountId}/automations`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Automations
      </Link>
      <PageHeader
        title="Trigger links"
        description="Tracked links for messages. Each contact gets their own copy: a click is recorded on the contact and can start a workflow (trigger “Clicked a trigger link”)."
        actions={create}
      />
      {links.length === 0 ? (
        <EmptyState icon={Link2} title="No trigger links yet" action={create}>
          For example, a “Book a call” link in a nurture email: everyone who clicks it gets the “hot lead” tag and a WhatsApp follow-up.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Link</th>
                <th className={table.th}>Merge tag</th>
                <th className={table.th}>Clicks</th>
                <th className={table.th}>People</th>
                <th className={table.th} />
              </tr>
            </thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.id} className={table.row}>
                  <td className={table.td}>
                    <p className="font-medium text-ink">{l.name}</p>
                    <p className="max-w-xs truncate text-xs text-muted" title={l.destinationUrl}>{l.destinationUrl}</p>
                  </td>
                  <td className={table.td}>
                    <CopyLink url={`{{trigger_link.${l.slug}}}`} />
                  </td>
                  <td className={table.td}>{l.clicks}</td>
                  <td className={table.td}>{l.people}</td>
                  <td className={`${table.td} text-right`}>
                    {canManage(ctx.level) ? (
                      <ActionForm action={deleteTriggerLinkAction.bind(null, subAccountId, l.id)}>
                        <SubmitButton variant="ghost" size="sm" className="text-danger" confirm={`Delete the trigger link "${l.name}"? Links already sent stop working.`}>Delete</SubmitButton>
                      </ActionForm>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
