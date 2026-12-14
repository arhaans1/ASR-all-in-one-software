"use client";

import { IntentLink as Link } from "@/components/intent-link";
import { useState } from "react";
import { Checkbox, Field, SelectField } from "@/components/ui";

/** Product GST: whether it applies, whether the price includes it, and an HSN/SAC override. */
export function GstFields({
  profileHref,
  registered,
  rate,
  defaults,
}: {
  profileHref: string;
  registered: boolean;
  rate: number;
  defaults?: { gstApplicable: boolean; gstInclusive: boolean; hsnSac: string | null };
}) {
  const [on, setOn] = useState(defaults?.gstApplicable ?? false);
  return (
    <div className="space-y-3 rounded-xl border border-line p-3">
      <Checkbox name="gstApplicable" checked={on} onChange={(e) => setOn(e.target.checked)} label="GST applicable (INR prices only)" />
      {on ? (
        <>
          <SelectField label="The price above" name="gstInclusive" defaultValue={defaults?.gstInclusive === false ? "exclusive" : "inclusive"}>
            <option value="inclusive">Includes GST (the buyer pays the price)</option>
            <option value="exclusive">Excludes GST ({rate}% is added at checkout)</option>
          </SelectField>
          <Field label="HSN/SAC" name="hsnSac" defaultValue={defaults?.hsnSac ?? ""} hint="optional, overrides Settings" pattern="[0-9]{4,8}" placeholder="999293" />
          {!registered ? (
            <p className="rounded-lg bg-warning/10 p-3 text-xs text-ink">
              Add your GSTIN, legal name and address in <Link href={profileHref} className="underline">Settings</Link>. Until then no GST is added and no invoices are issued.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
