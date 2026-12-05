import { GST_STATES, type AgencyBillingProfile } from "@asr/core";
import { Field, Label, SelectField, Textarea } from "@/components/ui";

/** The agency's billing details for ASR's GST invoice: asked when subscribing, editable later. */
export function AgencyBillingFields({ profile, agencyName }: { profile: AgencyBillingProfile | null; agencyName: string }) {
  return (
    <>
      <Field label="Business name" name="legalName" required maxLength={200} defaultValue={profile?.legalName ?? agencyName} hint="as on your GST registration, if you have one" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="GSTIN" name="gstin" maxLength={20} defaultValue={profile?.gstin ?? ""} placeholder="27ABCDE1234F1Z5" hint="optional" autoComplete="off" />
        <SelectField label="State" name="stateCode" defaultValue={profile?.stateCode ?? ""}>
          <option value="">Choose…</option>
          {Object.entries(GST_STATES)
            .sort((a, b) => a[1].localeCompare(b[1]))
            .map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
        </SelectField>
      </div>
      <div>
        <Label htmlFor="billing-address" hint="needed with a GSTIN">Billing address</Label>
        <Textarea id="billing-address" name="address" rows={3} maxLength={500} defaultValue={profile?.address ?? ""} placeholder="Street, city, state, PIN" />
      </div>
      <p className="text-xs text-muted">
        These go on your GST invoice for each payment. With a GSTIN you get a B2B invoice you can claim input tax credit on, and the state is taken from it.
      </p>
    </>
  );
}
