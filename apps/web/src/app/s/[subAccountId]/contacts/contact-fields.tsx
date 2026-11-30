import type { CustomFieldDef } from "@asr/core";
import { Field, Label, Select } from "@/components/ui";

type Values = Partial<Record<"firstName" | "lastName" | "email" | "phone" | "companyName" | "source", string | null>> & {
  tags?: string[];
  customFields?: Record<string, unknown>;
};

function CustomInput({ def, value }: { def: CustomFieldDef; value: unknown }) {
  const name = `cf:${def.key}`;
  const id = `cf-${def.key}`;
  const text = value === undefined || value === null ? "" : String(value);
  switch (def.type) {
    case "checkbox":
      return (
        <label className="flex items-center gap-2 pt-1 text-sm text-ink">
          <input type="hidden" name={name} value="" />
          <input type="checkbox" name={name} value="on" defaultChecked={value === true} className="size-4 accent-[var(--brand)]" />
          {def.label}
        </label>
      );
    case "select":
      return (
        <div>
          <Label htmlFor={id}>{def.label}</Label>
          <Select id={id} name={name} defaultValue={text}>
            <option value="">—</option>
            {def.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </Select>
        </div>
      );
    case "number":
      return <Field label={def.label} name={name} id={id} type="number" step="any" defaultValue={text} />;
    case "date":
      return <Field label={def.label} name={name} id={id} type="date" defaultValue={text} />;
    case "url":
      return <Field label={def.label} name={name} id={id} defaultValue={text} placeholder="example.com" />;
    default:
      return <Field label={def.label} name={name} id={id} defaultValue={text} />;
  }
}

/** The contact form fields, shared by "add" and "edit", including the account's custom fields. */
export function ContactFields({
  values = {},
  autoFocus,
  customFields = [],
}: {
  values?: Values;
  autoFocus?: boolean;
  customFields?: CustomFieldDef[];
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="First name" name="firstName" defaultValue={values.firstName ?? ""} autoFocus={autoFocus} />
        <Field label="Last name" name="lastName" defaultValue={values.lastName ?? ""} />
      </div>
      <Field label="Email" name="email" type="email" defaultValue={values.email ?? ""} placeholder="name@example.com" />
      <Field label="Phone" name="phone" type="tel" defaultValue={values.phone ?? ""} placeholder="+91 98100 00000" />
      <Field label="Company" name="companyName" defaultValue={values.companyName ?? ""} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Tags" hint="comma separated" name="tags" defaultValue={values.tags?.join(", ") ?? ""} placeholder="lead, webinar" />
        <Field label="Source" name="source" defaultValue={values.source ?? ""} placeholder="Meta ads" />
      </div>
      {customFields.length ? (
        <div className="space-y-4 border-t border-line pt-4">
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Custom fields</p>
          {customFields.map((def) => (
            <CustomInput key={def.id} def={def} value={values.customFields?.[def.key]} />
          ))}
        </div>
      ) : null}
    </>
  );
}
