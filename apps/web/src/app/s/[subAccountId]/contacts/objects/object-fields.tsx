import { Field } from "@/components/ui";

type Obj = { name: string; pluralName: string; primaryLabel: string; description: string | null };

/** The object form's inputs (add and edit). */
export function ObjectFields({ object, autoFocus }: { object?: Obj; autoFocus?: boolean }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name (one)" name="name" required maxLength={40} placeholder="Property" defaultValue={object?.name ?? ""} autoFocus={autoFocus} />
        <Field label="Name (many)" name="pluralName" required maxLength={40} placeholder="Properties" defaultValue={object?.pluralName ?? ""} />
      </div>
      <Field label="What each record is called" name="primaryLabel" maxLength={40} placeholder="Name" hint="Like “Address” for properties or “Registration number” for vehicles." defaultValue={object?.primaryLabel ?? ""} />
      <Field label="Description" name="description" maxLength={500} defaultValue={object?.description ?? ""} />
    </>
  );
}
