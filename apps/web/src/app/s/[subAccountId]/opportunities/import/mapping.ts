/** Column mapping for the deal CSV import. Browser-safe (no server imports). */

export type DealTarget =
  | ""
  | "title"
  | "stage"
  | "status"
  | "value"
  | "currency"
  | "lostReason"
  | "fullName"
  | "firstName"
  | "lastName"
  | "email"
  | "phone"
  | "companyName"
  | `cf:${string}`;

export const DEAL_TARGETS: { value: DealTarget; label: string }[] = [
  { value: "title", label: "Deal name" },
  { value: "stage", label: "Stage" },
  { value: "status", label: "Status" },
  { value: "value", label: "Value" },
  { value: "currency", label: "Currency" },
  { value: "lostReason", label: "Lost reason" },
  { value: "fullName", label: "Contact name" },
  { value: "firstName", label: "Contact first name" },
  { value: "lastName", label: "Contact last name" },
  { value: "email", label: "Contact email" },
  { value: "phone", label: "Contact phone" },
  { value: "companyName", label: "Company" },
];

const SYNONYMS: Record<string, DealTarget> = {
  dealname: "title", deal: "title", opportunity: "title", opportunityname: "title", title: "title", dealtitle: "title",
  stage: "stage", pipelinestage: "stage", dealstage: "stage",
  status: "status", dealstatus: "status", opportunitystatus: "status",
  value: "value", amount: "value", dealvalue: "value", opportunityvalue: "value", leadvalue: "value", price: "value",
  currency: "currency",
  lostreason: "lostReason", reason: "lostReason",
  contactname: "fullName", name: "fullName", fullname: "fullName", customername: "fullName", leadname: "fullName", clientname: "fullName",
  firstname: "firstName", contactfirstname: "firstName", first: "firstName",
  lastname: "lastName", contactlastname: "lastName", last: "lastName", surname: "lastName",
  email: "email", contactemail: "email", emailaddress: "email", emailid: "email",
  phone: "phone", contactphone: "phone", mobile: "phone", phonenumber: "phone", mobilenumber: "phone", whatsapp: "phone", whatsappnumber: "phone",
  company: "companyName", companyname: "companyName", business: "companyName", businessname: "companyName",
};

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/** Best guess for each column; each target is used at most once. Pipeline, Owner, Created and Updated aren't imported. */
export function guessDealMapping(headers: string[], customFields: { key: string; label: string }[]): DealTarget[] {
  const used = new Set<DealTarget>();
  return headers.map((h) => {
    const n = norm(h);
    const custom = customFields.find((f) => norm(f.key) === n || norm(f.label) === n);
    const guess: DealTarget = custom ? `cf:${custom.key}` : (SYNONYMS[n] ?? "");
    if (!guess || used.has(guess)) return "";
    used.add(guess);
    return guess;
  });
}

export const DEAL_SAMPLE_CSV =
  "Deal name,Stage,Status,Value,Contact name,Email,Phone\r\n" +
  "Website redesign,,Open,45000,Priya Sharma,priya@example.com,+91 98100 00001\r\n" +
  "Coaching programme,,Won,25000,Rahul Verma,rahul@example.com,+91 98100 00002\r\n";
