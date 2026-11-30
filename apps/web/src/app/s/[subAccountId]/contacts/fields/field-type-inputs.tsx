"use client";

import { CUSTOM_FIELD_TYPES } from "@asr/core/field-types";
import { useState } from "react";
import { Label, Select, Textarea } from "@/components/ui";

/** Type picker that reveals the choices box for dropdown fields. */
export function FieldTypeInputs() {
  const [type, setType] = useState("text");
  return (
    <>
      <div>
        <Label htmlFor="field-type">Type</Label>
        <Select id="field-type" name="type" value={type} onChange={(e) => setType(e.target.value)}>
          {CUSTOM_FIELD_TYPES.map((t) => (
            <option key={t.type} value={t.type}>
              {t.label}
            </option>
          ))}
        </Select>
      </div>
      {type === "select" ? (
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
