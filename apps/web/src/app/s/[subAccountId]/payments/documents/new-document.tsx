import { KIND_LABEL, type DocumentKind } from "@asr/core/document-math";
import { FormDialog } from "@/components/form-dialog";
import { Field, SelectField } from "@/components/ui";
import { createDocumentAction } from "./actions";

type Choice = { id: string; name: string; detail: string };

/** "New proposal / estimate / contract / invoice": who it's for, GST or not, and a first product (all changeable after). */
export function NewDocumentButton({
  subAccountId,
  kind,
  contacts,
  products,
  contactId,
  triggerVariant = "primary",
  label,
}: {
  subAccountId: string;
  kind?: DocumentKind;
  contacts: Choice[];
  products: { id: string; name: string }[];
  contactId?: string;
  triggerVariant?: "primary" | "secondary";
  label?: string;
}) {
  return (
    <FormDialog
      trigger={label ?? (kind ? `New ${KIND_LABEL[kind].toLowerCase()}` : "New document")}
      triggerVariant={triggerVariant}
      title={kind ? `New ${KIND_LABEL[kind].toLowerCase()}` : "New document"}
      description="The client's details come from the contact and their company. You can change everything on the next page."
      action={createDocumentAction.bind(null, subAccountId)}
      submitLabel="Create draft"
    >
      <SelectField label="Type" name="kind" defaultValue={kind ?? "proposal"}>
        {(Object.keys(KIND_LABEL) as DocumentKind[]).map((k) => (
          <option key={k} value={k}>
            {KIND_LABEL[k]}
          </option>
        ))}
      </SelectField>
      <SelectField label="Client" name="contactId" defaultValue={contactId ?? ""}>
        <option value="">No contact yet (type the client&apos;s details)</option>
        {contacts.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
            {c.detail ? ` (${c.detail})` : ""}
          </option>
        ))}
      </SelectField>
      <SelectField label="Tax" name="gstMode" defaultValue="gst">
        <option value="gst">GST bill (CGST + SGST or IGST, GSTINs shown)</option>
        <option value="non_gst">Non-GST bill (no tax lines)</option>
      </SelectField>
      <Field label="Title" name="title" hint="optional" maxLength={200} placeholder="Website redesign" />
      {products.length ? (
        <SelectField label="Start with a product (optional)" name="productId" defaultValue="">
          <option value="">—</option>
          {products.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
      ) : null}
    </FormDialog>
  );
}
