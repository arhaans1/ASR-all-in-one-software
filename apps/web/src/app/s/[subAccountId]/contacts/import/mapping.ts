/** Column mapping for CSV import. Browser-safe (no server imports). */

export type Target =
  | ""
  | "firstName"
  | "lastName"
  | "fullName"
  | "email"
  | "phone"
  | "companyName"
  | "tags"
  | "source"
  | `cf:${string}`;

export const STANDARD_TARGETS: { value: Target; label: string }[] = [
  { value: "fullName", label: "Full name" },
  { value: "firstName", label: "First name" },
  { value: "lastName", label: "Last name" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "companyName", label: "Company" },
  { value: "tags", label: "Tags" },
  { value: "source", label: "Source" },
];

const SYNONYMS: Record<string, Target> = {
  firstname: "firstName", first: "firstName", fname: "firstName", givenname: "firstName",
  lastname: "lastName", last: "lastName", lname: "lastName", surname: "lastName", familyname: "lastName",
  name: "fullName", fullname: "fullName", contactname: "fullName", customername: "fullName", leadname: "fullName", clientname: "fullName",
  email: "email", emailaddress: "email", mail: "email", emailid: "email", eaddress: "email",
  phone: "phone", mobile: "phone", phonenumber: "phone", mobilenumber: "phone", mobileno: "phone", phoneno: "phone",
  whatsapp: "phone", whatsappnumber: "phone", contactnumber: "phone", cell: "phone", telephone: "phone",
  company: "companyName", companyname: "companyName", business: "companyName", businessname: "companyName",
  organisation: "companyName", organization: "companyName", firm: "companyName",
  tags: "tags", tag: "tags", labels: "tags", label: "tags",
  source: "source", leadsource: "source", utmsource: "source", channel: "source",
};

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/** Best guess for each column; each target is used at most once. */
export function guessMapping(headers: string[], customFields: { key: string; label: string }[]): Target[] {
  const used = new Set<Target>();
  return headers.map((h) => {
    const n = norm(h);
    const custom = customFields.find((f) => norm(f.key) === n || norm(f.label) === n);
    const guess: Target = custom ? `cf:${custom.key}` : (SYNONYMS[n] ?? "");
    if (!guess || used.has(guess)) return "";
    used.add(guess);
    return guess;
  });
}

export const SAMPLE_CSV =
  "Full name,Email,Phone,Company,Tags,Source\r\n" +
  "Priya Sharma,priya@example.com,+91 98100 00001,Sharma Dental,\"lead, webinar\",Meta ads\r\n" +
  "Rahul Verma,rahul@example.com,+91 98100 00002,,lead,Website\r\n";
