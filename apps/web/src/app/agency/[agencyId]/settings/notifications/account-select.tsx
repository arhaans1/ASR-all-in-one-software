"use client";

import { SelectField } from "@/components/ui";

/** Shows the chosen account straight away. */
export function AccountSelect({ accounts, value }: { accounts: { id: string; name: string }[]; value: string }) {
  return (
    <SelectField label="Account" name="account" key={value} defaultValue={value} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </SelectField>
  );
}
