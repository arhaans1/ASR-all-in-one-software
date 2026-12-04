import { GST_STATES } from "@asr/core/gst-states";
import { Field, Label, SelectField, Textarea } from "@/components/ui";

type Company = { name: string; website: string | null; phone: string | null; email: string | null; address: string | null; industry: string | null; description: string | null; gstin?: string | null; pan?: string | null; stateCode?: string | null };

/** The company form's inputs (add and edit). */
export function CompanyFields({ company, autoFocus }: { company?: Company; autoFocus?: boolean }) {
  return (
    <>
      <Field label="Company name" name="name" required maxLength={200} defaultValue={company?.name ?? ""} autoFocus={autoFocus} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Website" name="website" placeholder="example.com" maxLength={300} defaultValue={company?.website ?? ""} />
        <Field label="Industry" name="industry" maxLength={100} defaultValue={company?.industry ?? ""} />
        <Field label="Phone" name="phone" type="tel" maxLength={40} defaultValue={company?.phone ?? ""} />
        <Field label="Email" name="email" type="email" maxLength={200} defaultValue={company?.email ?? ""} />
      </div>
      <Field label="Billing address" name="address" maxLength={500} defaultValue={company?.address ?? ""} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="GSTIN" name="gstin" maxLength={15} placeholder="Optional" defaultValue={company?.gstin ?? ""} />
        <Field label="PAN" name="pan" maxLength={10} placeholder="Optional" defaultValue={company?.pan ?? ""} />
        <SelectField label="State" name="stateCode" defaultValue={company?.stateCode ?? ""}>
          <option value="">—</option>
          {Object.entries(GST_STATES).map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </SelectField>
      </div>
      <div>
        <Label htmlFor="f-description">Notes</Label>
        <Textarea id="f-description" name="description" rows={3} maxLength={5000} defaultValue={company?.description ?? ""} />
      </div>
    </>
  );
}
