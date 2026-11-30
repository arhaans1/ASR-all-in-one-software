import { Field } from "@/components/ui";

type Values = Partial<Record<"firstName" | "lastName" | "email" | "phone" | "companyName" | "source", string | null>> & {
  tags?: string[];
};

/** The contact form fields, shared by "add" and "edit". */
export function ContactFields({ values = {}, autoFocus }: { values?: Values; autoFocus?: boolean }) {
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
    </>
  );
}
