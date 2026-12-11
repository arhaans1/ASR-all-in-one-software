import type { CustomFieldDef } from "@asr/core";
import { CustomFieldsSection } from "@/components/custom-field-input";
import { Field } from "@/components/ui";
import { NeedOneOf } from "./need-one-of";

type Values = Partial<Record<"firstName" | "lastName" | "email" | "phone" | "companyName" | "source", string | null>> & {
  tags?: string[];
  customFields?: Record<string, unknown>;
};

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
      <NeedOneOf names={["firstName", "lastName", "email", "phone"]} message="Add a name, email or phone to save this contact." />
      <Field label="Company" name="companyName" defaultValue={values.companyName ?? ""} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Tags" hint="comma separated" name="tags" defaultValue={values.tags?.join(", ") ?? ""} placeholder="lead, webinar" />
        <Field label="Source" name="source" defaultValue={values.source ?? ""} placeholder="Meta ads" />
      </div>
      <CustomFieldsSection defs={customFields} values={values.customFields} />
    </>
  );
}
