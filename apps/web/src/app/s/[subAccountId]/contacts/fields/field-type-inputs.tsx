"use client";

import { CUSTOM_FIELD_TYPES, OPTION_FIELD_TYPES, type CustomFieldType } from "@asr/core/field-types";
import { useState } from "react";
import { Label, Select, Textarea } from "@/components/ui";

const GROUPS = [...new Set(CUSTOM_FIELD_TYPES.map((t) => t.group))];

/** Type picker (grouped) that reveals the choices box for dropdown / radio fields. */
export function FieldTypeInputs() {
  const [type, setType] = useState<CustomFieldType>("text");
  return (
    <>
      <div>
        <Label htmlFor="field-type">Type</Label>
        <Select id="field-type" name="type" value={type} onChange={(e) => setType(e.target.value as CustomFieldType)}>
          {GROUPS.map((g) => (
            <optgroup key={g} label={g}>
              {CUSTOM_FIELD_TYPES.filter((t) => t.group === g).map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </div>
      {OPTION_FIELD_TYPES.includes(type) ? (
        <div>
          <Label htmlFor="field-options" hint="one per line">
            Choices
          </Label>
          <Textarea id="field-options" name="options" rows={4} placeholder={"Cold\nWarm\nHot"} required />
        </div>
      ) : null}
    </>
  );
}
