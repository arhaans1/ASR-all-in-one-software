"use client";

import { useState } from "react";
import { Field, Label, Select } from "@/components/ui";

export type MenuLinkValues = { label: string; url: string; openIn: "new_tab" | "embed"; subAccountIds: string[] | null };

/** The fields of the "Add link" / "Edit link" dialog (agency Settings → Menu links). */
export function MenuLinkFields({ initial, accounts, idPrefix }: { initial?: MenuLinkValues; accounts: { id: string; name: string }[]; idPrefix: string }) {
  const [scope, setScope] = useState<"all" | "some">(initial?.subAccountIds ? "some" : "all");
  const chosen = new Set(initial?.subAccountIds ?? []);
  return (
    <div className="space-y-4">
      <Field label="Name in the menu" name="label" id={`${idPrefix}-label`} defaultValue={initial?.label} maxLength={40} required placeholder="Monthly report" />
      <Field
        label="Link"
        name="url"
        id={`${idPrefix}-url`}
        type="url"
        defaultValue={initial?.url}
        maxLength={2000}
        required
        placeholder="https://"
        hint="Add {{account.id}} or {{account.name}} and each client account opens its own page."
      />
      <div>
        <Label htmlFor={`${idPrefix}-open`}>Opens</Label>
        <Select id={`${idPrefix}-open`} name="openIn" defaultValue={initial?.openIn ?? "new_tab"}>
          <option value="new_tab">In a new tab</option>
          <option value="embed">Inside the app</option>
        </Select>
        <p className="mt-1 text-xs text-muted">Some sites (Google, Facebook and others) don&apos;t allow being shown inside another app; use a new tab for those.</p>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-ink">Show in</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="scope" value="all" checked={scope === "all"} onChange={() => setScope("all")} /> All client accounts, including new ones
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="scope" value="some" checked={scope === "some"} onChange={() => setScope("some")} /> Only these accounts
        </label>
        {scope === "some" ? (
          accounts.length ? (
            <div className="ml-6 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
              {accounts.map((a) => (
                <label key={a.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="subAccountIds" value={a.id} defaultChecked={chosen.has(a.id)} /> {a.name}
                </label>
              ))}
            </div>
          ) : (
            <p className="ml-6 text-xs text-muted">No client accounts yet.</p>
          )
        ) : null}
      </fieldset>
    </div>
  );
}
