import { formatCustomValue, objectFieldDefs, type exportContacts, type exportObjectRecords, type listCustomFields } from "@asr/core";

/**
 * The rows (header first) of two "Export CSV" downloads whose columns are built in the app, shared by the download
 * routes and the MCP tool `export_csv` so both give the same file. Days are in the account's time zone.
 */

const dayFormat = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "Asia/Kolkata" });

/** Contacts → Export: the standard columns, every contact custom field (by label), then the day added. */
export function contactsCsvTable(rows: Awaited<ReturnType<typeof exportContacts>>, fields: Awaited<ReturnType<typeof listCustomFields>>, timeZone: string) {
  const day = dayFormat(timeZone);
  const header = ["First name", "Last name", "Email", "Phone", "Company", "Tags", "Source", ...fields.map((f) => f.label), "Added", "Other emails"];
  const body = rows.map((c) => [
    c.firstName,
    c.lastName,
    c.email,
    c.phone,
    c.companyName,
    c.tags.join(", "),
    c.source,
    ...fields.map((f) => formatCustomValue(f, c.customFields[f.key])),
    day.format(c.createdAt),
    c.otherEmails,
  ]);
  return [header, ...body];
}

/** A custom object's "Export CSV": the columns "Import CSV" reads, plus every linked contact and the day added. */
export function objectRecordsCsvTable(data: Awaited<ReturnType<typeof exportObjectRecords>>, timeZone: string) {
  const { object, rows } = data;
  const day = dayFormat(timeZone);
  const defs = objectFieldDefs(object.fields);
  const header = [object.primaryLabel, ...defs.map((d) => d.label), "Contact email", "Contact phone", "Contacts", "Added"];
  const body = rows.map((r) => [r.name, ...defs.map((d) => objectCell(r.values[d.key])), r.email, r.phone, r.people.filter(Boolean).join(", "), day.format(r.createdAt)]);
  return [header, ...body];
}

/** Values as "Import CSV" reads them: plain numbers, dates as YYYY-MM-DD, Yes / No, choices joined with commas. */
function objectCell(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map(String).join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}
