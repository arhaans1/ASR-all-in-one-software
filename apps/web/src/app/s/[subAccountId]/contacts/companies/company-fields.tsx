import { Field, Label, Textarea } from "@/components/ui";

type Company = { name: string; website: string | null; phone: string | null; email: string | null; address: string | null; industry: string | null; description: string | null };

/** The company form's inputs (add and edit). */
export function CompanyFields({ company, autoFocus }: { company?: Company; autoFocus?: boolean }) {
  return (
    <>
      <Field label="Company name" name="name" required maxLength={200} defaultValue={company?.name ?? ""} autoFocus={autoFocus} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Website" name="website" placeholder="example.com" maxLength={300} defaultValue={company?.website ?? ""} />
        <Field label="Industry" name="industry" maxLength={100} defaultValue={company?.industry ?? ""} />
        <Field label="Phone" name="phone" type="tel" maxLength={40} defaultValue={company?.phone ?? ""} />
        <Field label="Email" name="email" type="email" maxLength={200} defaultValue={company?.email ?? ""} />
      </div>
      <Field label="Address" name="address" maxLength={500} defaultValue={company?.address ?? ""} />
      <div>
        <Label htmlFor="f-description">Notes</Label>
        <Textarea id="f-description" name="description" rows={3} maxLength={5000} defaultValue={company?.description ?? ""} />
      </div>
    </>
  );
}
