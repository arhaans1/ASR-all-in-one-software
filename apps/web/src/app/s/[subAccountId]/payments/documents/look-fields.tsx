"use client";

import { useState } from "react";
import { Field, Input, Label, SelectField } from "@/components/ui";

export type LookValues = { style: string | null; accentColor: string | null; subtitle?: string | null; headerLocation: string | null };

/**
 * How a document looks (docs/DOCUMENTS.md "Styles"): in Document settings for the account, and on a template or a document
 * for that one only. Left empty there, it follows Document settings.
 */
export function LookFields({ values, scope, id = scope, subtitle = true }: { values: LookValues; scope: "settings" | "template" | "document"; id?: string; subtitle?: boolean }) {
  const [color, setColor] = useState(values.accentColor ?? "");
  const own = scope === "settings";
  const valid = /^#[0-9a-f]{6}$/i.test(color);
  return (
    <div className="grid gap-4 sm:grid-cols-2" data-look-fields="">
      {subtitle ? (
        <Field
          id={`${id}-subtitle`}
          label="Subtitle"
          name="subtitle"
          maxLength={200}
          defaultValue={values.subtitle ?? ""}
          placeholder={scope === "template" ? "As in Document settings" : "for {{contact.name}}"}
          hint="optional; merge fields work"
          className="sm:col-span-2"
        />
      ) : null}
      <SelectField id={`${id}-style`} label="Style" name="style" defaultValue={values.style ?? ""}>
        <option value="">{own ? "By type (editorial proposals and contracts)" : "As in Document settings"}</option>
        <option value="editorial">Editorial</option>
        <option value="classic">Classic</option>
      </SelectField>
      <div>
        <Label htmlFor={`${id}-accent`} hint="optional">Accent colour</Label>
        <div className="flex gap-2">
          <input type="color" aria-label="Pick the accent colour" value={valid ? color.toLowerCase() : "#d45b43"} onChange={(e) => setColor(e.target.value)} className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-line bg-surface p-1" />
          <Input id={`${id}-accent`} name="accentColor" value={color} maxLength={7} placeholder={own ? "Your Brand Kit's colour" : "As in Document settings"} onChange={(e) => setColor(e.target.value)} />
        </div>
      </div>
      <Field id={`${id}-city`} label="City" name="headerLocation" maxLength={100} defaultValue={values.headerLocation ?? ""} placeholder={own ? "Mumbai" : "As in Document settings"} hint="in the header" />
    </div>
  );
}
