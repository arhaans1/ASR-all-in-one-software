import { canManage, listCustomObjects } from "@asr/core";
import { ArrowLeft, Boxes } from "lucide-react";
import { RowLink } from "@/components/row-link";
import { FormDialog } from "@/components/form-dialog";
import { ButtonLink, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createObjectAction } from "./actions";
import { ObjectFields } from "./object-fields";

export const metadata = { title: "Custom objects" };

/** Record types the account defines itself (Properties, Vehicles, Policies…), linked to contacts. */
export default async function ObjectsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  const admin = canManage(ctx.level);
  const objects = await asUser((tx) => listCustomObjects(tx, subAccountId));
  const base = `/s/${subAccountId}/contacts`;

  const addButton = admin ? (
    <FormDialog trigger="New object" title="New custom object" description="Then add its fields." action={createObjectAction.bind(null, subAccountId)} submitLabel="Create" wide>
      <ObjectFields autoFocus />
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader
        title="Custom objects"
        description="Keep your own kinds of records, like properties, vehicles or policies, with their own fields, and link them to contacts."
        actions={
          <>
            <ButtonLink href={base} variant="ghost">
              <ArrowLeft /> Contacts
            </ButtonLink>
            {addButton}
          </>
        }
      />
      {objects.length === 0 ? (
        <EmptyState icon={Boxes} title="No custom objects yet" action={addButton}>
          {admin ? "Create one for anything your contacts own, buy or book that a contact field can't hold." : "An admin can create them."}
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Object</th>
                <th className={table.th}>Fields</th>
                <th className={`${table.th} text-right`}>Records</th>
              </tr>
            </thead>
            <tbody>
              {objects.map((o) => (
                <tr data-click-row="" key={o.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/objects/${o.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                      {o.pluralName}
                    </RowLink>
                    {o.description ? <p className="text-xs text-muted">{o.description}</p> : null}
                  </td>
                  <td className={`${table.td} text-muted`}>{[o.primaryLabel, ...o.fields.map((f) => f.label)].slice(0, 6).join(", ")}{o.fields.length > 5 ? "…" : ""}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{o.records}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
